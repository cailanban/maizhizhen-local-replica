import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildSeed } from './lib/seed.mjs';
import { richMocks, threadSummary, uavMissionDetail, stationApplications, stationArchives } from './lib/mock-data.mjs';
import { loadKnowledge } from './lib/kg.mjs';
import * as llm from './lib/llm.mjs';
import { loadMetrics } from './lib/detector.mjs';
import { buildQaModels, qaAsk, qaStream, realDetect, weatherCompare, weatherRisk, llmAdminOverview, llmVerifyAll, serviceStatus } from './lib/real-routes.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const FIX_DIR = path.join(DATA_DIR, 'fixtures');
const RUNTIME_DIR = path.join(DATA_DIR, 'runtime');
const STATE_FILE = path.join(RUNTIME_DIR, 'state.json');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

fs.mkdirSync(RUNTIME_DIR, { recursive: true });

const openapi = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'openapi.json'), 'utf8'));
const fixturesIndex = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'fixtures_index.json'), 'utf8'));
const fixtures = {};
for (const [template, info] of Object.entries(fixturesIndex)) {
  try { fixtures[template] = JSON.parse(fs.readFileSync(path.join(FIX_DIR, info.file), 'utf8')); } catch {}
}
const meTemplate = JSON.parse(fs.readFileSync(path.join(FIX_DIR, 'api__auth__me.json'), 'utf8'));
const diseases = fixtures['/api/detect/diseases'] || [];
const weatherRules = fixtures['/api/weather/diseases'] || [];
const knowledge = loadKnowledge(DATA_DIR);


let state = loadState();
const sessions = new Map();

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
  }
  const s = buildSeed(DATA_DIR);
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
  return s;
}
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  }, 80);
}
function nextId(kind) {
  state.nextIds[kind] = (state.nextIds[kind] || 1) + 1;
  return state.nextIds[kind];
}

const PERMS = {
  farmer: ['diagnose', 'qa', 'weather', 'history'],
  nongjizhan: ['diagnose', 'qa', 'weather', 'history', 'annotate'],
  admin: ['diagnose', 'qa', 'weather', 'history', 'annotate', 'dashboard', 'admin', 'llm', 'llmadmin', 'aihub'],
};
function roleCn(role) { return ({ farmer: '农户', nongjizhan: '农技站', admin: '系统管理员' })[role] || role; }

function publicUser(u) {
  return {
    ...meTemplate, id: u.id, username: u.username, role: u.role, role_cn: roleCn(u.role),
    role_desc: u.role === 'admin' ? '系统管理、模型调度与平台治理' : u.role === 'nongjizhan' ? '农技服务、样本复核与统防调度' : '田间拍照诊断与防治决策',
    org: u.org || '', full_name: u.full_name || u.username, permissions: PERMS[u.role] || PERMS.farmer,
    password_set: true, must_change_password: false, phone: u.phone || null, email: u.email || null,
    avatar: u.avatar || '', last_login: new Date().toISOString().slice(0, 19).replace('T', ' '),
  };
}
const SECRET_FILE = path.join(RUNTIME_DIR, 'jwt_secret.key');
const JWT_SECRET = (() => {
  try { const s = fs.readFileSync(SECRET_FILE, 'utf8').trim(); if (s.length >= 32) return s; } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 }); } catch {}
  return s;
})();
function signPayload(payloadB64) { return crypto.createHmac('sha256', JWT_SECRET).update(payloadB64).digest('base64url'); }
function makeToken(u, refresh = false) {
  const payload = Buffer.from(JSON.stringify({ id: u.id, username: u.username, exp: Date.now() + 30 * 86400000 })).toString('base64url');
  return `local.${refresh ? 'r.' : ''}${payload}.${signPayload(payload)}`;
}
function authResponse(u) {
  const pu = publicUser(u);
  return {
    access_token: makeToken(u), refresh_token: makeToken(u, true), token_type: 'bearer',
    username: u.username, role: u.role, full_name: u.full_name || '', org: u.org || '',
    must_change_password: false, password_set: true, permissions: pu.permissions,
  };
}
function currentUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) return null;
  if (sessions.has(token)) {
    const u = state.users.find(x => x.id === sessions.get(token));
    if (u && u.active !== false) return u;
  }
  try {
    const parts = token.split('.');
    if ((parts.length !== 3 && parts.length !== 4) || parts[0] !== 'local') return null;
    const payloadB64 = parts[parts.length - 2];
    const sig = parts[parts.length - 1];
    const expect = signPayload(payloadB64);
    const a = Buffer.from(sig), b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const p = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
    if (p.exp && Date.now() > p.exp) return null;
    const u = state.users.find(x => x.id === p.id || x.username === p.username) || null;
    return u && u.active !== false ? u : null;
  } catch { return null; }
}

// Build OpenAPI route table for template matching
const routeTemplates = [];
for (const [p, ops] of Object.entries(openapi.paths)) {
  const full = p.startsWith('/api') ? p : '/api' + p;
  const regex = new RegExp('^' + full.split('/').map(seg => {
    if (seg.startsWith('{') && seg.endsWith('}')) return `([^/]+)`;
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/') + '/?$');
  const keys = [...p.matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
  for (const method of Object.keys(ops)) routeTemplates.push({ full, raw: p, method: method.toUpperCase(), regex, keys });
}
routeTemplates.sort((a, b) => a.full.split('/').length - b.full.split('/').length || b.full.replace(/\{[^}]+\}/g, '').length - a.full.replace(/\{[^}]+\}/g, '').length);

function matchTemplate(method, pathname) {
  const p = pathname.startsWith('/api/') || pathname === '/api' ? pathname : null;
  if (p) {
    for (const r of routeTemplates) {
      if (r.method !== method) continue;
      const m = p.match(r.regex);
      if (m) {
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return { template: r.full, params };
      }
    }
  }
  // custom aliases used by some chunks
  const m = p && p.match(/^\/api\/history\/detection\/([^/]+)$/);
  if (m) return { template: '/api/history/detection/{log_id}', params: { log_id: m[1] }, method };
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

function sendJSON(res, status, data, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(data ?? {}));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(buf);
}
function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  const buf = Buffer.from(String(text));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

async function parseBody(req) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > 20 * 1024 * 1024) { const e = new Error('请求体过大（上限 20MB）'); e.statusCode = 413; throw e; }
    chunks.push(c);
  }
  const buf = Buffer.concat(chunks);
  const ct = String(req.headers['content-type'] || '');
  if (!buf.length) return {};
  if (ct.includes('application/json')) { try { return JSON.parse(buf.toString('utf8')); } catch { return {}; } }
  if (ct.includes('multipart/form-data')) {
    try {
      const wr = new Request('http://local/' + Math.random(), { method: 'POST', headers: { 'content-type': ct }, body: buf });
      const fd = await wr.formData();
      const out = {};
      for (const [k, v] of fd.entries()) {
        if (typeof v === 'string') out[k] = v;
        else out[k] = { filename: v.name, type: v.type, data: Buffer.from(await v.arrayBuffer()) };
      }
      return out;
    } catch { return { _raw: buf }; }
  }
  const params = new URLSearchParams(buf.toString('utf8'));
  return Object.fromEntries(params.entries());
}

function pagination(items, q) {
  const page = Math.max(1, Number(q.page || 1));
  const size = Math.min(200, Math.max(1, Number(q.page_size || q.limit || 20)));
  return { items: items.slice((page - 1) * size, page * size), total: items.length, page, page_size: size };
}

function buildHistoryStats(days = 30) {
  const since = Date.now() - Number(days) * 86400000;
  const rows = state.detections.filter(d => new Date(d.created_at.replace(' ', 'T')).getTime() >= since);
  const map = new Map();
  for (const r of rows) map.set(r.disease_type, (map.get(r.disease_type) || 0) + 1);
  const trend = [];
  const n = Math.min(90, Math.max(7, Number(days) || 30));
  for (let i = n - 1; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    trend.push({ date: dt, count: rows.filter(r => r.created_at.slice(0, 10) === dt).length });
  }
  return { total: rows.length, avg_confidence: rows.length ? Number((rows.reduce((s, r) => s + r.confidence, 0) / rows.length).toFixed(4)) : 0, distribution: [...map.entries()].map(([disease_type, c]) => ({ disease_type, c, count: c, value: c })), trend };
}

function handleAuth(template, method, pathname, query, body, user) {
  if (template === '/api/public/stats') {
    const m = loadMetrics();
    const clsCount = (m?.generic?.classes || []).length || 11;
    return { status: 200, data: { ...fixtures['/api/public/stats'], detect_classes: clsCount, knowledge_diseases: Object.keys(knowledge.details).length, graph_nodes: knowledge.graph.nodes.length, graph_relations: knowledge.graph.edges.length, deploy_mode: 'cloud', show_demo_accounts: true, demo_accounts: [
      { u: 'farmer', p: '123456', role: 'farmer' }, { u: 'station', p: '123456', role: 'nongjizhan' }, { u: 'admin', p: '123456', role: 'admin' },
    ], detections_total: state.detections.length } };
  }
  if (template === '/api/auth/roles') return { status: 200, data: fixtures['/api/auth/roles'] };
  if (template === '/api/auth/channels/status') return { status: 200, data: fixtures['/api/auth/channels/status'] };
  if (template === '/api/auth/human-token') return { status: 200, data: { human_token: 'local-human-token-' + Date.now(), expires_in: 600 } };
  if (template === '/api/auth/login' || template === '/api/auth/login/password' || template === '/api/auth/otp') {
    const u = state.users.find(x => x.username === (body.username || body.target || '').trim());
    if (!u || u.active === false) return { status: 401, data: { detail: '账号不存在或已停用' } };
    if (template !== '/api/auth/otp' && body.password !== undefined && u.password !== body.password) return { status: 401, data: { detail: '密码错误' } };
    const t = makeToken(u); sessions.set(t, u.id);
    return { status: 200, data: authResponse(u) };
  }
  if (template === '/api/auth/remember/refresh') {
    const t = String(body.refresh_token || '');
    const raw = t.split('.').pop();
    try {
      const p = JSON.parse(Buffer.from(raw, 'base64url').toString());
      const u = state.users.find(x => x.id === p.id);
      if (u) return { status: 200, data: authResponse(u) };
    } catch {}
    return { status: 401, data: { detail: '登录状态已失效' } };
  }
  if (template === '/api/auth/register' || template === '/api/auth/register/channel') {
    const username = (body.username || '').trim() || ('u' + String(Date.now()).slice(-8));
    if (state.users.some(x => x.username === username)) return { status: 400, data: { detail: '用户名已存在' } };
    const u = { id: nextId('plot') + 100, username, password: body.password || '123456', role: ['farmer', 'nongjizhan'].includes(body.role) ? body.role : 'farmer', full_name: body.full_name || username, org: body.org || '', active: true, created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
    state.users.push(u); saveState();
    return { status: 200, data: template.endsWith('channel') ? authResponse(u) : { msg: '注册成功，请登录' } };
  }
  if (template === '/api/auth/me') return user ? { status: 200, data: publicUser(user) } : { status: 401, data: { detail: '请先登录' } };
  if (template === '/api/auth/profile') {
    if (user && body && typeof body === 'object') { Object.assign(user, { full_name: body.full_name ?? user.full_name, org: body.org ?? user.org, username: body.username ?? user.username }); saveState(); return { status: 200, data: publicUser(user) }; }
    return { status: 200, data: publicUser(user) };
  }
  if (template === '/api/auth/bindings') {
    return { status: 200, data: { ...fixtures['/api/auth/bindings'], username: user?.username, role: user?.role } };
  }
  if (template === '/api/auth/account/impact') return { status: 200, data: { role: user?.role || 'farmer', role_cn: roleCn(user?.role || 'farmer'), can_cancel: user?.role !== 'admin', need_password: true, plots: state.plots.length, detections: state.detections.length, threads: state.threads.length, qa_turns: state.qaHistory.length } };
  if (pathname.startsWith('/api/auth/')) return { status: 200, data: { ok: true, msg: '本地复刻环境已完成该操作（不发送真实短信或邮件）', detail: 'ok', sent: true, target_masked: '***' } };
  return null;
}

async function handleAPI(req, res, url, body, user) {
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const pathname = url.pathname.replace(/\/$/, '') || '/';
  const q = Object.fromEntries(url.searchParams.entries());
  const matched = matchTemplate(method, pathname) || matchTemplate('POST', pathname) || matchTemplate('PUT', pathname);
  const template = matched?.template || pathname;
  const params = matched?.params || {};
  const ctx = { state, query: q, template, user, body, params, kg: knowledge, metrics: loadMetrics(), llm };
  // pass id param alias for admin user handlers
  if (params.user_id) q.id = params.user_id;

  const authRes = handleAuth(template, method, pathname, q, body, user);
  if (authRes) return respond(res, authRes);

  // ===== 认证与最小权限控制（QA 加固）=====
  const PUBLIC_API = new Set(['/api/health', '/health', '/openapi.json']);
  if (!user && !PUBLIC_API.has(pathname)) return respond(res, { status: 401, data: { detail: '缺少认证凭证' } });
  const role = user?.role || '';
  const isAdmin = role === 'admin';
  const isStation = role === 'nongjizhan' || isAdmin;
  if ((pathname.startsWith('/api/admin/') || pathname.startsWith('/api/security-center/') || pathname === '/api/export/users') && !isAdmin) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname.startsWith('/api/ai-hub/') && !isAdmin) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname.startsWith('/api/learning/') && !isStation) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname.startsWith('/api/insight/') && !isStation) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname.startsWith('/api/detect-params') && !isStation) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname.startsWith('/api/uav/') && method !== 'GET' && !isStation) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });
  if (pathname === '/api/history/pool' && !isStation) return respond(res, { status: 403, data: { detail: '当前角色无权执行该操作' } });

  if (pathname === '/api/health' || pathname === '/health') return respond(res, { status: 200, data: fixtures['/api/health'] || { status: 'ok' } });
  if (pathname === '/openapi.json') return respond(res, { status: 200, data: openapi });
  if (pathname === '/api/qa/stream' && method === 'POST') return await qaStream(req, res, body || {}, { user, state, nextId, saveState, knowledge });
  if (pathname === '/api/qa/models' && method === 'GET') return respond(res, { status: 200, data: await buildQaModels(user) });

  // Disease library & search
  if (pathname === '/api/detect/diseases' && method === 'GET') return respond(res, { status: 200, data: diseases });
  if (template === '/api/detect/disease/{name}' && method === 'GET') {
    const nm = decodeURIComponent(params.name || q.name || '');
    const d = knowledge.details[nm] || Object.values(knowledge.details).find(x => x.name_cn === nm || x.name_en === nm);
    if (d) return respond(res, { status: 200, data: d });
    return respond(res, { status: 404, data: { detail: '未找到该病害档案' } });
  }
  if (pathname === '/api/detect/search' && method === 'GET') {
    const kw = String(q.keyword || q.q || q.query || '').trim();
    const results = diseases.filter(d => !kw || JSON.stringify([d.name_cn, d.name_en, d.alias, d.farmer_summary]).includes(kw));
    return respond(res, { status: 200, data: { query: kw, results: results.slice(0, 20), matched_by: kw ? '知识库全文与别名匹配' : null, source: 'knowledge_base' } });
  }

  // 真实 YOLO 推理检测（inference/serve.py）
  if ((pathname === '/api/detect/' || pathname === '/api/detect' || pathname === '/api/detect/region') && method === 'POST') {
    const out = await realDetect({ body, user, state, nextId, saveState, knowledge, publicDir: PUBLIC_DIR });
    return respond(res, out);
  }
  if (pathname === '/api/detect/spot-check' && method === 'POST') {
    const id = nextId('pool');
    state.pool.unshift({ id, image_id: body.image_id || 'spot' + id, image_url: state.detections[0]?.image_url || '/static/demo_samples/sample_15_rust_leaf.jpg', image_path: '', image_missing: false, status: 'pending', disease_type: '', confidence: 0.61, detections: body.detections ? safeJSON(body.detections, []) : [], username: user?.username || 'farmer', created_at: nowStr(), source: '人工抽检' });
    saveState();
    return respond(res, { status: 200, data: { ok: true, pool_id: id, msg: '已提交抽检样本' } });
  }

  // QA（真实大模型 RAG）
  if (pathname === '/api/qa/ask' && method === 'POST') {
    try {
      const out = await qaAsk({ body, user, state, nextId, saveState, knowledge });
      return respond(res, out);
    } catch (e) {
      return respond(res, { status: 503, data: { detail: '大模型服务不可用（请确认 Ollama 已运行）：' + String(e?.message || e).slice(0, 160) } });
    }
  }
  if (pathname === '/api/qa/history' && method === 'GET') return respond(res, { status: 200, data: state.qaHistory.slice(0, 50) });
  if (pathname === '/api/qa/history/clear' && method === 'POST') { state.qaHistory = []; saveState(); return respond(res, { status: 200, data: { ok: true, msg: '已清空' } }); }

  // Weather（真实 Open-Meteo + 真实预报驱动风险计算）
  if (pathname.startsWith('/api/weather/')) {
    const cacheDir = path.join(DATA_DIR, 'cache', 'weather');
    if (pathname === '/api/weather/risk' && method === 'GET') {
      const out = await weatherRisk({ query: q, state, weatherRules, cityNameFor, cacheDir });
      return respond(res, out);
    }
    if (pathname === '/api/weather/compare' && method === 'GET') {
      const out = await weatherCompare({ query: q, state, weatherRules, cityNameFor, cacheDir });
      return respond(res, out);
    }
    if (pathname === '/api/weather/advice' && method === 'PUT') { state.weatherAdvice[body.dtype] = body.content; saveState(); return respond(res, { status: 200, data: { ok: true } }); }
    if (pathname.startsWith('/api/weather/advice/') && method === 'DELETE') { delete state.weatherAdvice[pathname.split('/').pop()]; saveState(); return respond(res, { status: 200, data: { ok: true } }); }
    if (fixtures[template] && method === 'GET') return respond(res, { status: 200, data: fixtures[template] });
  }

  // Plots
  if (template.startsWith('/api/plots') || pathname === '/api/plots') {
    const pr = handlePlots(template, pathname, method, q, body, params, user);
    if (pr) return respond(res, pr);
  }

  // History & lesions & trash
  if (pathname.startsWith('/api/history') || pathname.startsWith('/api/lesions/')) {
    const hr = handleHistory(pathname, method, q, body, params, user);
    if (hr) return respond(res, hr);
  }

  // Consult & expert work orders
  if (pathname.startsWith('/api/consult/')) {
    const cr = handleConsult(template, pathname, method, q, body, params, user);
    if (cr) return respond(res, cr);
  }

  // Spray tasks
  if (pathname.startsWith('/api/spray/')) {
    if (pathname === '/api/spray/window' && method === 'GET') return respond(res, { status: 200, data: fixtures['/api/spray/window'] });
    if ((pathname === '/api/spray/task' || pathname === '/api/spray/tasks') && method === 'POST') {
      const plot = state.plots.find(p => String(p.id) === String(body.plot_id));
      const t = { id: nextId('spray'), ...body, plot_name: plot?.name || '未关联地块', area_mu: plot?.area_mu || 0, status: 'planned', created_at: nowStr() };
      state.sprayTasks.push(t); saveState(); return respond(res, { status: 200, data: t });
    }
    if (pathname.startsWith('/api/spray/task/')) {
      const id = Number(pathname.split('/').pop());
      const t = state.sprayTasks.find(x => x.id === id);
      if (method === 'DELETE') { state.sprayTasks = state.sprayTasks.filter(x => x.id !== id); saveState(); return respond(res, { status: 200, data: { ok: true } }); }
      if (t) { Object.assign(t, body || {}); saveState(); return respond(res, { status: 200, data: t }); }
    }
    if (pathname === '/api/spray/tasks') return respond(res, { status: 200, data: { items: state.sprayTasks, total: state.sprayTasks.length, page: 1, page_size: 50 } });
  }

  // Policies (stateful)
  if (pathname.startsWith('/api/policies')) {
    const pr = handlePolicies(template, pathname, method, q, body, params);
    if (pr) return respond(res, pr);
  }

  // UAV stateful create/update
  if (pathname === '/api/uav/mission' && method === 'POST') {
    const plot = state.plots.find(p => String(p.id) === String(body.plot_id));
    const m = { id: nextId('uavMission'), name: body.name || '新建巡检任务', status: 'open', plot_id: body.plot_id || null, plot_name: plot?.name || '', sorties: Number(body.sorties || 1), note: body.note || '', region: body.region || plot?.region || '河南省郑州市', region_code: body.region_code || '410105', latitude: body.latitude || plot?.latitude || 34.75, longitude: body.longitude || plot?.longitude || 113.63, crs: body.crs || 'gcj02', crs_in: body.crs || 'gcj02', device_sn: body.device_sn || 'M3TD-001', created_at: nowStr(), updated_at: nowStr(), frame_count: 0, frames_total: 0, progress: 0, frames: [] };
    state.uavMissions.unshift(m); saveState();
    return respond(res, { status: 200, data: { mission: m, id: m.id, region_source: 'plot' } });
  }
  if (template === '/api/uav/mission/{mission_id}') {
    const id = Number(params.mission_id);
    const m = state.uavMissions.find(x => x.id === id) || state.uavMissions[0];
    if (method === 'PATCH' || method === 'PUT') { if (m) { Object.assign(m, body || {}); m.updated_at = nowStr(); saveState(); } return respond(res, { status: 200, data: m || { ok: true } }); }
    return respond(res, { status: 200, data: uavMissionDetail(state, id) });
  }
  if (pathname === '/api/uav/locate' && method === 'POST') {
    return respond(res, { status: 200, data: { matched: true, latitude: body.latitude, longitude: body.longitude, decision: { region_path_text: '河南省/郑州市/金水区/杨金路街道', region_code: '410105', source: '坐标反查（本地内置区划）' }, items: [] } });
  }
  if (pathname === '/api/uav/frame' || pathname === '/api/uav/frames') {
    const m = state.uavMissions.find(x => String(x.id) === String(body.mission_id)) || state.uavMissions[0];
    const f = { id: Date.now() % 1000000, mission_id: m?.id, image_url: '/static/demo_samples/sample_15_rust_leaf.jpg', url: '/static/demo_samples/sample_15_rust_leaf.jpg', disease: '锈病', confidence: 0.86, latitude: m?.latitude || 34.75, longitude: m?.longitude || 113.63, created_at: nowStr() };
    if (m) { m.frames = m.frames || []; m.frames.push(f); m.frame_count = m.frames.length; m.frames_total = m.frames.length; saveState(); }
    return respond(res, { status: 200, data: { ok: true, item: f, id: f.id, detections: [] } });
  }

  // Feedback stateful
  if (pathname === '/api/feedback' && method === 'POST') {
    const f = { id: nextId('feedback'), username: user?.username || 'farmer', full_name: user?.full_name || '', role: user?.role || 'farmer', category: body.category || '功能建议', content: body.content || body.message || '', status: 'pending', reply: '', created_at: nowStr() };
    state.feedback.unshift(f); saveState();
    return respond(res, { status: 200, data: { ok: true, msg: '反馈已提交', item: f, id: f.id } });
  }

  // 真实能力状态与 LLM 管理（异步探测 Ollama / 推理服务）
  if (pathname === '/api/system/service-status' && method === 'GET') return respond(res, { status: 200, data: await serviceStatus(knowledge) });
  if ((pathname === '/api/admin/llm' || pathname === '/api/llm/models') && method === 'GET') return respond(res, { status: 200, data: await llmAdminOverview() });
  if (pathname === '/api/admin/llm/verify-all' && method === 'POST') return respond(res, { status: 200, data: await llmVerifyAll() });
  if (pathname.startsWith('/api/admin/llm/keys/') && pathname.endsWith('/test') && method === 'POST') {
    const provider = pathname.split('/')[5];
    if (provider === 'deepseek') { const p = await llmVerifyAll(); return respond(res, { status: 200, data: { ok: p.results.some(r => r.ok), detail: p.results.map(r => `${r.model}: ${r.ok ? '可用 ' + r.latency_ms + 'ms' : '失败'}`).join('；'), results: p.results } }); }
    return respond(res, { status: 200, data: { ok: false, detail: '该厂商未配置密钥' } });
  }

  // Rich role/admin/learning/UAV/LLM endpoints
  const rich = richMocks(ctx);
  if (rich !== undefined && (method === 'GET' || template === '/api/insight/ask')) return respond(res, { status: 200, data: rich });
  if (method !== 'GET') {
    const out = handleRichWrite(template, pathname, method, body, q, rich);
    saveState();
    return respond(res, { status: 200, data: out });
  }

  // ===== QA 补齐：CSV 导出 / 详情 / 资料下载 / 区划 / KG / 维护状态 =====
  if (method === 'GET') {
    const csv = buildCsvExport(pathname, q, user);
    if (csv) return sendCsv(res, csv.filename, csv.csv);
    let mm;
    if ((mm = pathname.match(/^\/api\/admin\/consult-threads\/(\d+)$/))) {
      const t = state.threads.find(x => x.id === Number(mm[1]));
      if (!t) return respond(res, { status: 404, data: { detail: '工单不存在' } });
      const detail = {
        ...threadSummary(t), expert_name: t.expert_name || '', messages: t.messages, close_note: t.close_note || '',
        farmer_name: t.full_name || t.username, farmer_org: t.org || '郑东种粮合作社',
        expert_phone: t.expert_id ? '13800001002' : '',
        contact_phone: q.reveal === '1' ? (t.contact_phone || '13800001000') : (t.contact_phone ? t.contact_phone : ''),
        contact_wechat: q.reveal === '1' ? (t.contact_wechat || 'mz-farmer') : (t.contact_wechat ? t.contact_wechat : ''),
      };
      return respond(res, { status: 200, data: detail });
    }
    if ((mm = pathname.match(/^\/api\/admin\/feedback\/(\d+)$/))) {
      const f = (state.feedback || []).find(x => x.id === Number(mm[1]));
      return f ? respond(res, { status: 200, data: f }) : respond(res, { status: 404, data: { detail: '反馈不存在' } });
    }
    if ((mm = pathname.match(/^\/api\/admin\/station-applications\/(\d+)(?:\/materials\/(\d+))?$/))) {
      const id = Number(mm[1]);
      if (mm[2] !== undefined) return sendPlaceholder(res, 'material', id, Number(mm[2]));
      const a = stationApplications().find(x => x.id === id);
      if (!a) return respond(res, { status: 404, data: { detail: '申请不存在' } });
      return respond(res, { status: 200, data: { ...a, note: '从事植保/农技推广工作，申请开通农技站账号参与线上农事服务与样本复核。', history: [{ action: '提交申请', at: a.created_at, by: a.full_name }] } });
    }
    if ((mm = pathname.match(/^\/api\/admin\/station-archives\/(\d+)(?:\/files\/(\d+))?$/))) {
      const id = Number(mm[1]);
      if (mm[2] !== undefined) return sendPlaceholder(res, 'archive', id, Number(mm[2]));
      const a = stationArchives().find(x => x.id === id) || stationArchives()[0];
      return respond(res, { status: 200, data: { ...a, files: a.files.map((f, i) => ({ ...f, mime: f.mime || 'image/svg+xml', idx: i, index: f.index ?? i })) } });
    }
    if (pathname === '/api/admin/kg/stats') return respond(res, { status: 200, data: graphStatsPayload(knowledge) });
    if (pathname === '/api/admin/gnn/predict') return respond(res, { status: 200, data: gnnPredict(knowledge, q) });
    if (pathname === '/api/admin/fewshot/status') return respond(res, { status: 200, data: { enabled: false, ready: false, reason: '少样本分类扩展未启用（检测能力以训练好的 YOLOv8 权重提供）', classes: [], shots: 0 } });
    if (pathname === '/api/admin/housekeeping/status') {
      state.housekeeping = state.housekeeping || { enabled: true, retention_days: 7, last_run: null, last_result: null };
      return respond(res, { status: 200, data: state.housekeeping });
    }
    if ((mm = pathname.match(/^\/api\/learning\/models\/([^/]+)\/guard$/))) {
      const item = learningModelItems(ctx.metrics).find(x => String(x.id) === decodeURIComponent(mm[1]));
      if (!item) return respond(res, { status: 404, data: { detail: '模型版本不存在' } });
      return respond(res, { status: 200, data: { version_id: item.id, version: item.version, report: modelGuardReport(item, ctx.metrics) } });
    }
    if ((mm = pathname.match(/^\/api\/qa\/history\/(\d+)$/))) {
      const h = (state.qaHistory || []).find(x => x.id === Number(mm[1]));
      return h ? respond(res, { status: 200, data: h }) : respond(res, { status: 404, data: { detail: '问答记录不存在' } });
    }
    if (pathname === '/api/region/children') return respond(res, { status: 200, data: regionChildren(q.parent_code || '') });
    if (pathname === '/api/region/search') {
      const kw = String(q.keyword || '').trim();
      const items = regionSearch(kw, Math.max(1, Math.min(200, Number(q.limit || 50))));
      return respond(res, { status: 200, data: { items, count: items.length, keyword: kw } });
    }
    if (pathname === '/api/region/detail') {
      const d = regionDetail(q.code || '');
      return d ? respond(res, { status: 200, data: d }) : respond(res, { status: 404, data: { detail: '未找到该区划' } });
    }
    if (pathname === '/api/gis/overview') return respond(res, { status: 200, data: gisOverview() });
  }
  if (method === 'POST' && pathname === '/api/admin/housekeeping/config') {
    state.housekeeping = { ...(state.housekeeping || { enabled: true, retention_days: 7, last_run: null, last_result: null }), ...(body && typeof body === 'object' ? body : {}) };
    saveState();
    return respond(res, { status: 200, data: { ok: true, msg: '清理策略已保存', ...state.housekeeping } });
  }
  if (method === 'POST' && pathname === '/api/admin/housekeeping/run') {
    const hs = state.housekeeping || { enabled: true, retention_days: 7, last_run: null, last_result: null };
    const cutoff = Date.now() - Number(hs.retention_days || 7) * 86400000;
    const before = state.trashDetections.length;
    state.trashDetections = state.trashDetections.filter(d => new Date(String(d.created_at).replace(' ', 'T')).getTime() >= cutoff);
    hs.last_run = nowStr();
    hs.last_result = { deleted: before - state.trashDetections.length, kept: state.trashDetections.length };
    state.housekeeping = hs; saveState();
    return respond(res, { status: 200, data: { ok: true, msg: '清理完成', ...hs } });
  }

  // Domain fallbacks for remaining GET endpoints
  if (method === 'GET') {
    if (fixtures[template] !== undefined) return respond(res, { status: 200, data: clone(fixtures[template]) });
    if (pathname.includes('/versions')) return respond(res, { status: 200, data: { versions: [] } });
    if (pathname.includes('/threads')) return respond(res, { status: 200, data: { items: [], total: 0, threads: [] } });
    if (pathname.includes('/pool')) return respond(res, { status: 200, data: state.pool });
    return respond(res, { status: 200, data: { items: [], total: 0, ok: true, running: false, status: 'idle', counts: {} } });
  }

  // Generic write success
  if (pathname.includes('/reply') || pathname.includes('/status') || pathname.includes('/role') || pathname.includes('/active')) {
    applySimpleEntityMutation(template, pathname, body, q);
  }
  saveState();
  return respond(res, { status: 200, data: { ok: true, msg: '已保存（本地复刻）', detail: 'ok', item: body || {}, result: { ok: true } } });
}

function respond(res, r) { sendJSON(res, r.status || 200, r.data); }
function nowStr() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }
function safeJSON(s, d) { try { return JSON.parse(s); } catch { return d; } }

function handlePlots(template, pathname, method, q, body, params, user) {
  if (template === '/api/plots' && method === 'GET') {
    let items = state.plots.filter(p => q.status === '全部' || q.status === 'archived' ? true : q.status === '在管' ? p.status === '在管' : q.status ? p.status === q.status : p.status === '在管');
    if (q.keyword) items = items.filter(p => JSON.stringify(p).includes(q.keyword));
    if (q.region) items = items.filter(p => String(p.region).includes(q.region));
    return { status: 200, data: pagination(items, q) };
  }
  if (pathname === '/api/plots' && method === 'POST') {
    const p = { id: nextId('plot'), name: body.name || '新建地块', code: body.code || '', region: body.region || '河南省郑州市', address: body.address || '', area_mu: Number(body.area_mu || 50), crop: body.crop || '小麦', variety: body.variety || '', soil: body.soil || '', irrigation: body.irrigation || '', sowing_date: body.sowing_date || '', status: '在管', note: body.note || '', latitude: Number(body.latitude || 34.75), longitude: Number(body.longitude || 113.63), coord_crs: body.coord_crs || 'gcj02', detections_count: 0, last_diagnosis: '', is_owner: true, owner_name: user?.full_name || '示范农户', created_at: nowStr(), updated_at: nowStr(), province: '河南省', city: '郑州市', county: '金水区', province_code: '41', city_code: '4101', county_code: '410105' };
    state.plots.unshift(p); saveState();
    return { status: 200, data: { ...p, plot: p, msg: '地块已创建' } };
  }
  if (pathname === '/api/plots/archived/list') return { status: 200, data: { items: state.plots.filter(p => p.status !== '在管'), count: state.plots.filter(p => p.status !== '在管').length } };
  if (pathname.includes('delete-requests') || pathname.includes('edit-requests')) return { status: 200, data: { items: [], pending: 0 } };
  const m = pathname.match(/^\/api\/plots\/(\d+)(\/.*)?$/);
  if (m) {
    const id = Number(m[1]); const sub = m[2] || '';
    const p = state.plots.find(x => x.id === id);
    if (!p) return { status: 404, data: { detail: '地块不存在' } };
    if (method === 'PUT' || method === 'PATCH') { Object.assign(p, body || {}, { updated_at: nowStr() }); saveState(); return { status: 200, data: p }; }
    if (sub === '/unarchive') { p.status = '在管'; saveState(); return { status: 200, data: { ok: true, hint: '已恢复在管' } }; }
    if (sub === '/delete-request' || sub === '/edit-request') return { status: 200, data: { ok: true, id: 1, hint: '申请已提交' } };
    if (sub === '/timeline') { const items = state.detections.filter(d => d.plot_id === id); return { status: 200, data: { items, total: items.length } }; }
    if (sub === '/summary') {
      const rows = state.detections.filter(d => d.plot_id === id);
      const dist = {}; rows.forEach(r => { dist[r.disease_type] = (dist[r.disease_type] || 0) + 1; });
      return { status: 200, data: { plot_id: id, plot: p, days: Number(q.days || 30), total: rows.length, detection_total: rows.length, disease_dist: Object.entries(dist).map(([k, v]) => ({ disease_type: k, c: v, count: v })), distribution: Object.entries(dist).map(([k, v]) => ({ disease_type: k, c: v, count: v })), last_disease: rows[0]?.disease_type || null, last_at: rows[0]?.created_at || null, avg_confidence: 0.85, items: rows } };
    }
    return { status: 200, data: { ...p, plot: p } };
  }
  return null;
}

function handleHistory(pathname, method, q, body, params, user) {
  if (pathname === '/api/history/detections' && method === 'GET') {
    let rows = [...state.detections];
    if (q.disease_type || q.disease) rows = rows.filter(r => r.disease_type.includes(q.disease_type || q.disease));
    if (q.plot_id) rows = rows.filter(r => String(r.plot_id) === String(q.plot_id));
    if (q.keyword) rows = rows.filter(r => JSON.stringify(r).includes(q.keyword));
    return { status: 200, data: pagination(rows, { page_size: 10, ...q }) };
  }
  if (pathname === '/api/history/stats') return { status: 200, data: buildHistoryStats(q.days || 30) };
  if (pathname === '/api/history/detection/trash') return { status: 200, data: pagination(state.trashDetections, q) };
  if (pathname === '/api/history/location-archive/groups') {
    const groups = new Map();
    for (const d of state.detections.filter(d => d.latitude && d.longitude)) { const key = d.region || '未标注地区'; groups.set(key, (groups.get(key) || 0) + 1); }
    const items = [...groups.entries()].map(([region, count], i) => ({ region, name: region, count, total: count, latitude: 34.75 + i * 0.08, longitude: 113.63 + i * 0.1 }));
    return { status: 200, data: { items, total_regions: items.length, total_records: state.detections.length } };
  }
  if (pathname === '/api/history/location-archive') return { status: 200, data: pagination(state.detections.filter(d => d.latitude), q) };
  if (pathname === '/api/history/pool' && method === 'GET') return { status: 200, data: state.pool.filter(p => !q.status || q.status === 'all' || p.status === q.status) };
  if (pathname === '/api/history/detections/batch-delete' && method === 'POST') {
    const ids = (body.ids || []).map(Number); state.trashDetections.push(...state.detections.filter(d => ids.includes(d.id))); state.detections = state.detections.filter(d => !ids.includes(d.id)); saveState();
    return { status: 200, data: { ok: true, msg: '已移入回收站' } };
  }
  if (pathname === '/api/history/detections/clear' && method === 'POST') { state.trashDetections.push(...state.detections); state.detections = []; saveState(); return { status: 200, data: { ok: true, msg: '已清空' } }; }
  const m = pathname.match(/^\/api\/history\/detection\/(\w+)(\/.*)?$/);
  if (m) {
    const d = state.detections.find(x => String(x.id) === m[1]);
    if (!d) return { status: 404, data: { detail: '记录不存在' } };
    if (m[2] === '/note' || method === 'PATCH' || method === 'PUT') { d.note = body.note ?? d.note; saveState(); return { status: 200, data: d }; }
    if (method === 'DELETE') { state.detections = state.detections.filter(x => x.id !== d.id); state.trashDetections.push(d); saveState(); return { status: 200, data: { ok: true } }; }
    return { status: 200, data: { ...d, result: { detections: d.detections || [] }, prescription: { chemical: d.disease_type } } };
  }
  const lm = pathname.match(/^\/api\/lesions\/by-image\/([^/]+)$/);
  if (lm) {
    const rec = state.detections.find(x => x.image_id === lm[1]) || state.detections[0];
    return { status: 200, data: { image_id: lm[1], count: (rec?.detections || []).length, items: (rec?.detections || []).map((x, i) => ({ disease_type: x.class_cn, class_name: x.class_name || 'rust', confidence: x.confidence, position_label: '中部', position_zone: 'middle_center', center_x_pct: 45 + i * 5, center_y_pct: 50, bbox: x.bbox })), summary: { total: (rec?.detections || []).length } } };
  }
  return null;
}

function handleConsult(template, pathname, method, q, body, params, user) {
  const live = state.threads.filter(t => !t.deleted);
  if (pathname === '/api/consult/summary') {
    const mine = user?.role === 'farmer' ? live.filter(t => t.username === user.username || t.user_id === user.id) : live;
    return { status: 200, data: { role: user?.role || 'farmer', total: mine.length, pending: mine.filter(t => t.status === 'open').length, claimed: mine.filter(t => t.status === 'claimed').length, closed: mine.filter(t => t.status === 'closed').length, unread: mine.reduce((s, t) => s + (t.unread || 0), 0), deleted: state.threads.filter(t => t.deleted).length, ledger: { total: live.length } } };
  }
  if (pathname === '/api/consult/experts') return { status: 200, data: { experts: [{ id: 2, name: '李植保', org: '省农科院植保所', busy: 3 }, { id: 4, name: '张农技', org: '市农技推广中心', busy: 1 }] } };
  if (pathname === '/api/consult/my/contacts') return { status: 200, data: { contact_phone: '13800001000', contact_wechat: 'mz-farmer', name: user?.full_name || '示范农户', org: user?.org || '郑东种粮合作社' } };
  if (pathname === '/api/consult/image' && method === 'POST') {
    const f = body?.file || body?.image;
    if (f?.data) { const hash = crypto.createHash('md5').update(f.data).digest('hex').slice(0, 12); const rel = `/static/uploads/${hash}.jpg`; fs.writeFileSync(path.join(PUBLIC_DIR, rel), f.data); return { status: 200, data: { image_path: rel, url: rel, path: rel } }; }
    return { status: 200, data: { image_path: '/static/demo_samples/sample_15_rust_leaf.jpg', url: '/static/demo_samples/sample_15_rust_leaf.jpg' } };
  }
  if (pathname === '/api/consult/threads' && method === 'POST') {
    const t = { id: nextId('thread'), title: body.title || '农事问诊', status: 'open', symptom: body.symptom || '', crop: body.crop || '小麦', region: body.region || '河南省郑州市', plot_id: body.plot_id || null, plot_name: state.plots.find(p => p.id === body.plot_id)?.name || '', expert_id: body.expert_id || null, expert_name: body.expert_id ? '李植保' : '', user_id: user?.id || 1, username: user?.username || 'farmer', full_name: user?.full_name || '', created_at: nowStr(), updated_at: nowStr(), unread: 0, image_path: body.image_path || '', diagnosis_id: body.diagnosis_id || null, contact_phone: body.contact_phone || '', contact_wechat: body.contact_wechat || '', deleted: false, messages: [{ id: Date.now(), sender_role: 'farmer', sender_name: user?.full_name || '农户', body: body.symptom || body.title, kind: 'text', created_at: nowStr() }] };
    state.threads.unshift(t); saveState();
    return { status: 200, data: { ...threadSummary(t), thread: t, messages: t.messages } };
  }
  if (pathname === '/api/consult/threads' && method === 'GET') {
    let rows = user?.role === 'farmer' ? state.threads.filter(t => t.username === user.username || t.user_id === user.id) : state.threads;
    if (q.status && q.status !== 'all') {
      if (q.status === 'deleted' || q.status === 'trash') rows = rows.filter(t => t.deleted);
      else rows = rows.filter(t => !t.deleted && t.status === q.status);
    } else rows = rows.filter(t => !t.deleted);
    return { status: 200, data: { threads: rows.map(t => ({ ...threadSummary(t), can_claim: user?.role !== 'farmer' && t.status === 'open' })) } };
  }
  const m = pathname.match(/^\/api\/consult\/threads\/(\d+)(\/.*)?$/);
  if (m) {
    const t = state.threads.find(x => x.id === Number(m[1]));
    if (!t) return { status: 404, data: { detail: '工单不存在' } };
    const sub = m[2] || '';
    if (!sub) return { status: 200, data: { ...threadSummary(t), ...t, messages: t.messages, can_claim: user?.role !== 'farmer' && t.status === 'open' } };
    if (sub === '/messages' && method === 'GET') return { status: 200, data: { messages: t.messages, status: t.status, status_cn: threadSummary(t).status_cn, expert_name: t.expert_name, expert_id: t.expert_id, can_reply: !t.deleted, unread: t.unread || 0, msg_count: t.messages.length } };
    if (sub === '/messages' && method === 'POST') {
      t.messages.push({ id: Date.now(), thread_id: t.id, sender_role: user?.role === 'farmer' ? 'farmer' : 'expert', sender_name: user?.full_name || '用户', body: body.body || '', kind: body.kind || 'text', image_path: body.image_path || '', contact_phone: body.contact_phone || '', contact_wechat: body.contact_wechat || '', created_at: nowStr() });
      t.updated_at = nowStr(); if (t.status === 'open' && user?.role !== 'farmer') t.status = 'claimed'; saveState();
      return { status: 200, data: { ok: true, message: t.messages[t.messages.length - 1] } };
    }
    if (sub === '/claim') { t.status = 'claimed'; t.expert_id = user?.id || 2; t.expert_name = user?.full_name || '农技员'; saveState(); return { status: 200, data: { ok: true, ...threadSummary(t) } }; }
    if (sub === '/close') { t.status = 'closed'; t.close_note = body?.note || ''; saveState(); return { status: 200, data: { ok: true } }; }
    if (sub === '/delete') { t.deleted = true; saveState(); return { status: 200, data: { ok: true } }; }
    if (sub === '/restore') { t.deleted = false; saveState(); return { status: 200, data: { ok: true } }; }
    if (sub === '/purge') { state.threads = state.threads.filter(x => x.id !== t.id); saveState(); return { status: 200, data: { ok: true, message: '已删除' } }; }
    if (sub === '/read') { t.unread = 0; saveState(); return { status: 200, data: { ok: true } }; }
    if (sub === '/reassign') { t.expert_id = body.expert_id || null; t.expert_name = body.expert_id ? '李植保' : ''; if (!body.expert_id) t.status = 'open'; saveState(); return { status: 200, data: { ok: true, ...threadSummary(t) } }; }
    if (sub === '/contacts') return { status: 200, data: { ok: true } };
  }
  return null;
}

function handlePolicies(template, pathname, method, q, body, params) {
  if (pathname === '/api/policies/meta' || template === '/api/policies/meta') return { status: 200, data: fixtures['/api/policies/meta'] };
  if ((pathname === '/api/policies' || pathname === '/api/policies/') && method === 'GET') {
    const kw = String(q.keyword || '').toLowerCase(); const cat = String(q.category || '');
    const items = state.policies.filter(p => (!kw || JSON.stringify(p).toLowerCase().includes(kw)) && (!cat || p.category === cat));
    return { status: 200, data: { total: items.length, items } };
  }
  if (pathname === '/api/policies/search') {
    const kw = String(q.keyword || q.q || '').toLowerCase(); const items = state.policies.filter(p => !kw || JSON.stringify(p).toLowerCase().includes(kw));
    return { status: 200, data: { query: kw, total: items.length, items } };
  }
  const m = pathname.match(/^\/api\/policies\/([^/]+)$/);
  if (m) return { status: 200, data: state.policies.find(p => String(p.id) === decodeURIComponent(m[1])) || state.policies[0] };
  return null;
}

function handleRichWrite(template, pathname, method, body, q, rich) {
  applySimpleEntityMutation(template, pathname, body, q);
  if (pathname === '/api/insight/decision/task') {
    const plot = state.plots.find(p => p.id === Number(body.plot_id));
    const id = nextId('thread');
    const t = { id, title: `${body.disease || '病害'}防治工单：${plot?.name || '地块'}`, status: 'open', symptom: `${body.disease || '病害'}；建议 ${body.chemical || ''}；施药窗口 ${body.window || ''}`, crop: '小麦', region: plot?.region || '河南省郑州市', plot_id: body.plot_id || null, plot_name: plot?.name || '', expert_id: null, expert_name: '', user_id: 1, username: 'farmer', full_name: '示范农户', created_at: nowStr(), updated_at: nowStr(), unread: 0, deleted: false, messages: [{ id: Date.now(), sender_role: 'system', sender_name: '防治调度', body: `${body.disease || '病害'}优先处置：${body.chemical || ''}，窗口 ${body.window || ''}`, kind: 'text', created_at: nowStr() }] };
    state.threads.unshift(t); saveState();
    return { ok: true, id, thread_id: id, msg: '防治工单已下发', thread: threadSummary(t) };
  }
  if (template === '/api/learning/annotate' || pathname === '/api/learning/annotate') {
    const p = state.pool.find(x => String(x.id) === String(body.pool_id)); if (p) { p.status = 'annotated'; p.disease_type = body.disease_type; }
    state.annotations.unshift({ id: Date.now(), pool_id: body.pool_id, image_url: p?.image_url || '', image_path: p?.image_path || p?.image_url || '', disease_type: body.disease_type, note: body.note || '', annotator: '农技站值班员', annotator_name: '农技站值班员', username: 'station', created_at: nowStr() }); saveState();
    return { ok: true, msg: '标注已提交' };
  }
  if (pathname === '/api/learning/annotate/batch') { state.pool.forEach(p => { if ((body.pool_ids || []).includes(p.id)) { p.status = 'annotated'; p.disease_type = body.disease_type; } }); saveState(); return { ok: true, msg: '批量标注完成' }; }
  if (pathname === '/api/learning/trigger-train') { state.trainState = { running: true, stage: '本地模拟训练中', progress: 35, version: 'v3.2.1-rc' }; setTimeout(() => { state.trainState = { running: false, stage: '已完成', progress: 100, version: 'v3.2.1' }; saveState(); }, 5000); saveState(); return { ok: true, msg: '训练任务已启动' }; }
  if (pathname === '/api/learning/flywheel') return { enabled: !!body.enabled, result: { triggered: false, reason: body.enabled ? '已达到当前阈值，下轮样本入池自动训练' : '' } };
  if (template === '/api/admin/federation/clients') return { ok: true, item: { ...body, created_at: nowStr() } };
  if (template === '/api/admin/federation/delta') return { ok: true, accepted_nodes: (body.nodes || []).length || 1, rejected: [] };
  if (pathname === '/api/admin/gnn/train') return { ok: true, loss_first: 1.82, loss_last: 0.21, epochs: Number(q.epochs || 120) };
  if (pathname === '/api/admin/edge_ft/prepare') return { ok: true, rows: 41 };
  if (pathname.startsWith('/api/admin/llm/keys/') && pathname.endsWith('/test')) return { ok: true, detail: '本地复刻模拟测试通过', latency_ms: 48 };
  if (pathname.startsWith('/api/admin/llm/') && pathname.endsWith('/models')) return { ok: true, detail: '已获取模型列表', models: ['glm-4-flash', 'glm-4-plus', 'qwen-plus'] };
  if (pathname === '/api/admin/llm/verify-all') return { tested: 4, results: [{ provider: 'zhipu', ok: true, detail: '模拟通过', latency_ms: 42 }, { provider: 'ollama', ok: true, detail: '本地网关在线', latency_ms: 18 }] };
  if (pathname.startsWith('/api/admin/llm/keys')) return { ok: true, msg: '密钥已加密保存在本地复刻配置中' };
  if (template === '/api/admin/llm/custom') return { ok: true, msg: '自定义渠道已保存', item: { key: body.key || 'custom_local', ...body, enabled: true } };
  if (pathname === '/api/admin/llm/custom') return { ok: true, msg: '自定义渠道已保存', item: body };
  if (pathname === '/api/security-center/mitigate') return { ok: true, msg: '已加入本地防护观察名单' };
  if (pathname.includes('/station-applications/')) {
    const id = Number(pathname.split('/')[5]); return { ok: true, msg: '审核操作已完成', account: { username: body.username || 'nongji_station' }, id };
  }
  if (pathname.startsWith('/api/admin/policies/')) {
    if (pathname.endsWith('/collect')) return { collected: 2, skipped: 1 };
    if (pathname.endsWith('/upsert')) return { msg: '政策已保存为待审核', id: body.id || 'local-new' };
    return { ok: true, msg: '操作成功' };
  }
  if (pathname.startsWith('/api/feedback/')) return { ok: true, msg: '反馈状态已更新' };
  if (pathname === '/api/detect-params/weights/promote-scan') return { processed: 0, entries: [] };
  if (pathname === '/api/detect-params/reload-models') return { changed: [] };
  return { ok: true, msg: '操作成功（本地复刻）' };
}

function applySimpleEntityMutation(template, pathname, body, q) {
  const um = pathname.match(/^\/api\/admin\/users\/(\d+)/);
  if (um) { const u = state.users.find(x => String(x.id) === um[1]); if (u) { if (body.role) u.role = body.role; if (typeof body.active === 'boolean') u.active = body.active; } }
}

function cityNameFor(code) {
  const items = fixtures['/api/weather/cities']?.items || [];
  const c = items.find(x => x.code === code || `${Number(x.latitude).toFixed(2)},${Number(x.longitude).toFixed(2)}` === String(code));
  return c?.name || '郑州';
}

async function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { pathname = url.pathname; }
  if (pathname === '/openapi.json') return sendJSON(res, 200, openapi);
  if (pathname.startsWith('/static/uploads/')) {
    const fp = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (fp.startsWith(PUBLIC_DIR) && fs.existsSync(fp)) return serveFile(res, fp);
  }
  const fp = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (fp.startsWith(PUBLIC_DIR) && fs.existsSync(fp) && fs.statSync(fp).isFile()) return serveFile(res, fp);

  // Export CSV endpoints
  if (pathname.startsWith('/api/export/') || pathname === '/api/history/export') {
    return sendText(res, 200, '\ufeffID,图片编号,病害类型,置信度,诊断时间\n' + state.detections.map(d => `${d.id},${d.image_id},${d.disease_type},${d.confidence},${d.created_at}`).join('\n'), 'text/csv; charset=utf-8');
  }
  // Material file endpoints: return valid SVG placeholder image
  if (/\/(materials|files)\/\d+$/.test(pathname)) {
    return sendText(res, 200, '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="100%" height="100%" fill="#f6f1e7"/><text x="320" y="185" text-anchor="middle" font-size="24" fill="#2f6b55">资质材料 · 本地复刻示意</text><text x="320" y="235" text-anchor="middle" font-size="16" fill="#6d7b70">工作证 / 单位证明（演示占位）</text></svg>', 'image/svg+xml');
  }
  if (pathname.startsWith('/api/')) return sendJSON(res, 200, { ok: true, msg: 'ok', items: [], total: 0 });
  // SPA fallback
  serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
}
function serveFile(res, fp) {
  const ext = path.extname(fp).toLowerCase();
  const stat = fs.statSync(fp);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(fp).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname === '/openapi.json') {
      const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await parseBody(req) : {};
      const user = currentUser(req);
      return await handleAPI(req, res, url, body, user);
    }
    return await serveStatic(req, res, url);
  } catch (e) {
    if (e && e.statusCode === 413) {
      if (!res.headersSent) sendJSON(res, 413, { detail: e.message || '请求体过大' });
      return;
    }
    console.error('[server error]', req.method, req.url, e);
    if (!res.headersSent) sendJSON(res, 500, { detail: String(e?.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`麦智诊本地复刻平台已启动: http://${HOST}:${PORT}/`);
  console.log('本地演示账号：farmer/123456（农户）、station/123456（农技站）、admin/123456（管理员）');
});

// ===== QA 补齐辅助函数 =====
function sendCsv(res, filename, csv) {
  const buf = Buffer.from('\ufeff' + csv, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="export.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
  res.end(buf);
}
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvRows(rows) { return rows.map(r => r.map(csvCell).join(',')).join('\r\n'); }

function buildCsvExport(pathname, q, user) {
  if (pathname === '/api/export/plots') {
    const rows = [['编号', '地块名称', '地块编码', '区域', '面积(亩)', '作物', '品种', '状态', '最近诊断', '最近检出时间', '经度', '纬度']];
    for (const p of state.plots) rows.push([p.id, p.name, p.code, p.region, p.area_mu, p.crop, p.variety, p.status, p.last_diagnosis, p.last_detected_at, p.longitude, p.latitude]);
    return { filename: '地块档案.csv', csv: csvRows(rows) };
  }
  if (pathname === '/api/history/export' || pathname === '/api/export/detections' || pathname === '/api/export/my-detections') {
    let rows = [...state.detections];
    if (pathname === '/api/export/my-detections') rows = rows.filter(d => d.username === user?.username);
    if (q.disease_type || q.disease) rows = rows.filter(d => String(d.disease_type).includes(q.disease_type || q.disease));
    if (q.plot_id) rows = rows.filter(d => String(d.plot_id) === String(q.plot_id));
    if (q.keyword) rows = rows.filter(d => JSON.stringify(d).includes(q.keyword));
    const head = ['编号', '图片编号', '病害类型', '置信度', '地块ID', '区域', '经度', '纬度', '诊断用户', '备注', '诊断时间'];
    const out = [head, ...rows.map(d => [d.id, d.image_id, d.disease_type, d.confidence, d.plot_id ?? '', d.region || '', d.longitude ?? '', d.latitude ?? '', d.username || '', d.note || '', d.created_at])];
    return { filename: `麦智诊诊断记录_${new Date().toISOString().slice(0, 10)}.csv`, csv: csvRows(out) };
  }
  if (pathname === '/api/export/qa') {
    const out = [['编号', '提问', '回答', '病种', '模型', '提问用户', '时间'], ...(state.qaHistory || []).map(x => [x.id, x.question, String(x.answer || '').replace(/\s+/g, ' ').slice(0, 300), x.disease || '', x.model || '', x.username || '', x.created_at])];
    return { filename: '循证问答记录.csv', csv: csvRows(out) };
  }
  if (pathname === '/api/export/users') {
    const out = [['编号', '用户名', '姓名', '角色', '单位', '状态', '诊断次数', '注册时间'], ...state.users.map(u => [u.id, u.username, u.full_name || '', roleCn(u.role), u.org || '', u.active === false ? '停用' : '正常', state.detections.filter(d => d.user_id === u.id).length, u.created_at || ''])];
    return { filename: '用户表.csv', csv: csvRows(out) };
  }
  return null;
}

function sendPlaceholder(res, kind, id, idx) {
  const title = kind === 'material' ? '农技站申请材料' : '农技站资质档案';
  const sub = kind === 'material' ? '工作证 / 单位证明（本地演示占位图）' : '单位证明 / 资质文件（本地演示占位图）';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="100%" height="100%" fill="#f6f1e7"/><rect x="24" y="24" width="752" height="452" fill="none" stroke="#2f6b55" stroke-width="3" stroke-dasharray="10 8"/><text x="400" y="210" text-anchor="middle" font-size="30" fill="#2f6b55">${title} #${id}-${idx}</text><text x="400" y="266" text-anchor="middle" font-size="18" fill="#6d7b70">${sub}</text></svg>`;
  const buf = Buffer.from(svg, 'utf8');
  res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}

const HENAN_CITIES = [
  ['4101', '郑州市', 34.7466, 113.6254], ['4102', '开封市', 34.7972, 114.3077], ['4103', '洛阳市', 34.6197, 112.4540], ['4104', '平顶山市', 33.7662, 113.1926],
  ['4105', '安阳市', 36.0976, 114.3928], ['4106', '鹤壁市', 35.7482, 114.2951], ['4107', '新乡市', 35.3030, 113.9268], ['4108', '焦作市', 35.2159, 113.2418],
  ['4109', '濮阳市', 35.7619, 115.0290], ['4110', '许昌市', 34.0355, 113.8526], ['4111', '漯河市', 33.5815, 114.0166], ['4112', '三门峡市', 34.7725, 111.2001],
  ['4113', '南阳市', 32.9905, 112.5286], ['4114', '商丘市', 34.4370, 115.6505], ['4115', '信阳市', 32.1470, 114.0913], ['4116', '周口市', 33.6258, 114.6969],
  ['4117', '驻马店市', 33.0141, 114.0224], ['4190', '济源市', 35.0690, 112.6027],
];
const HENAN_ZONES = [
  ['410102', '中原区', 34.7480, 113.6130, '4101'], ['410103', '二七区', 34.7240, 113.6400, '4101'], ['410104', '管城回族区', 34.7530, 113.6770, '4101'],
  ['410105', '金水区', 34.8000, 113.6600, '4101'], ['410108', '惠济区', 34.8670, 113.6170, '4101'], ['410122', '中牟县', 34.7170, 114.0090, '4101'],
  ['410182', '新密市', 34.5400, 113.3910, '4101'], ['410183', '荥阳市', 34.7870, 113.3830, '4101'], ['410184', '新郑市', 34.3950, 113.7400, '4101'],
  ['410185', '登封市', 34.4550, 113.0500, '4101'], ['410202', '龙亭区', 34.8156, 114.3548, '4102'], ['410702', '红旗区', 35.3030, 113.8750, '4107'],
];
function regionAll() {
  const provs = ((fixtures['/api/region/tree']?.provinces) || (fixtures['/api/region/children']?.items) || []).map(p => ({ code: p.code, name: p.name, level: 1, parent_code: null, lat: p.lat, lon: p.lon }));
  const cities = HENAN_CITIES.map(([code, name, lat, lon]) => ({ code, name, level: 2, parent_code: '41', lat, lon }));
  const zones = HENAN_ZONES.map(([code, name, lat, lon, parent]) => ({ code, name, level: 3, parent_code: parent, lat, lon }));
  return [...provs, ...cities, ...zones];
}
function regionWithPath(n, all) {
  if (!n) return null;
  const names = [n.name], codes = [n.code];
  let cur = n;
  let guard = 0;
  while (cur.parent_code && guard++ < 6) {
    const p = all.find(x => x.code === cur.parent_code);
    if (!p) break;
    names.unshift(p.name); codes.unshift(p.code); cur = p;
  }
  return { ...n, path: codes.join('/'), path_names: names };
}
function regionSearch(keyword, limit) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const all = regionAll();
  return all.filter(n => n.name.includes(kw) || n.code === kw || n.code.startsWith(kw)).slice(0, limit).map(n => regionWithPath(n, all));
}
function regionDetail(code) {
  const all = regionAll();
  return regionWithPath(all.find(n => n.code === String(code)) || null, all);
}
function regionChildren(parentCode) {
  const all = regionAll();
  const pc = String(parentCode || '').trim();
  let items = pc ? all.filter(n => n.parent_code === pc) : all.filter(n => n.level === 1);
  items = items.map(n => regionWithPath(n, all));
  const lvls = [...new Set(items.map(i => i.level))];
  const names = ['', '省', '市', '区县', '乡镇', '村/组'];
  const lvl = lvls.length ? lvls[0] : (pc ? 2 : 1);
  return { level: lvl, level_name: names[lvl] || '区划', items, count: items.length };
}
function gisOverview() {
  const pts = state.detections.filter(d => d.latitude != null && d.longitude != null).map(d => ({ id: d.id, lat: d.latitude, lng: d.longitude, disease: d.disease_type, created_at: d.created_at }));
  const regionMap = new Map();
  for (const p of state.plots) regionMap.set(p.region, (regionMap.get(p.region) || 0) + 1);
  return {
    level: 'province', region: '河南省', plot_total: state.plots.length, detection_total: state.detections.length,
    area_mu: Number(state.plots.reduce((s, p) => s + (Number(p.area_mu) || 0), 0).toFixed(1)),
    regions: [...regionMap.entries()].map(([name, count]) => ({ name, count, plots: count })),
    points: pts,
    plots: state.plots.map(p => ({ id: p.id, name: p.name, lat: p.latitude, lng: p.longitude, region: p.region, area_mu: p.area_mu })),
  };
}
function graphStatsPayload(kg) {
  const g = kg.graph || { nodes: [], edges: [] };
  const nodeTypes = {}, edgeTypes = {};
  for (const n of g.nodes) nodeTypes[n.type] = (nodeTypes[n.type] || 0) + 1;
  for (const e of g.edges) edgeTypes[e.type] = (edgeTypes[e.type] || 0) + 1;
  return { ready: true, backend: 'memory', nodes: g.nodes.length, relations: g.edges.length, node_types: nodeTypes, edge_types: edgeTypes, built_at: g.built_at || null, sample_nodes: g.nodes.slice(0, 12).map(n => ({ id: n.id, type: n.type, label: n.label })) };
}
function gnnPredict(kg, q) {
  const kw = String(q.q || q.name || q.entity || q.query || '').trim();
  if (!kw) return { ok: false, detail: '缺少查询实体', node: null, neighbors: [], count: 0 };
  const g = kg.graph || { nodes: [], edges: [] };
  const node = g.nodes.find(n => n.id === kw) || g.nodes.find(n => n.label && (n.label.includes(kw) || kw.includes(n.label))) || null;
  if (!node) return { ok: false, detail: '未在图谱中找到该实体', node: null, neighbors: [], count: 0 };
  const neighbors = g.edges.filter(e => e.from === node.id || e.to === node.id).slice(0, 50).map(e => ({ from: e.from, to: e.to, type: e.type }));
  return { ok: true, node: { id: node.id, type: node.type, label: node.label }, neighbors, count: neighbors.length };
}
function learningModelItems(metrics) {
  const m = metrics || {};
  return Object.entries(m).filter(([, v]) => v && typeof v === 'object' && v.weight).map(([k, v], i) => ({
    id: 100 - i, version: v.weight, task: k, map50: v.mAP50 ?? null, test_mAP50: v.test_mAP50 ?? null, epochs: v.epochs ?? null,
  }));
}
function modelGuardReport(item, metrics) {
  const m = (metrics || {})[item.task] || {};
  const checks = [
    { name: '权重文件存在', passed: !!m.weight, detail: String(m.weight || '—') },
    { name: '验证集 mAP50 ≥ 0.15', passed: (Number(m.mAP50) || 0) >= 0.15, detail: 'mAP50=' + (m.mAP50 ?? '—') },
    { name: '测试集 mAP50 ≥ 0.15', passed: (Number(m.test_mAP50) || 0) >= 0.15, detail: 'test mAP50=' + (m.test_mAP50 ?? '—') },
  ];
  const verdict = checks.every(c => c.passed) ? 'promote' : 'keep';
  return { verdict, checks, generated_at: nowStr() };
}
