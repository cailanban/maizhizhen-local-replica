// 全量只读接口契约扫描：遍历 OpenAPI 所有 GET 端点（带管理员/农技站/农户 token），检查 5xx、非 JSON、超时、可疑空壳返回
import fs from 'fs';
const BASE = 'http://127.0.0.1:4173';
const OA = JSON.parse(fs.readFileSync('/Users/jxy/Documents/Trae-CN/temp_20261227_01/data/openapi.json', 'utf8'));
const paths = Object.keys(OA.paths).filter(p => OA.paths[p].get);
const tgLogin = async (u) => (await (await fetch(BASE + '/api/auth/login/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: '123456' }) })).json()).access_token;
const tokens = { admin: await tgLogin('admin'), station: await tgLogin('station'), farmer: await tgLogin('farmer') };
const SAMPLE = {
  name: '赤霉病', keyword: '赤霉', q: '赤霉', disease: '赤霉病', city: '34.7466,113.6254',
  plot_id: '1', id: '1', user_id: '1', version_id: '1', provider: 'deepseek', key: 'deepseek', filename: 'x.json',
  mission_id: '1', log_id: '1', image_id: 'x', pool_id: '1', thread_id: '1', pid: '1', tid: '1', archive_id: '1', idx: '0',
  kind: 'logs', target: 'all', type: 'all', status: 'all', page: '1', page_size: '10', limit: '10', days: '7', k: '3', scope: 'all', region: '4101',
};
const QUERY_SAMPLES = { page: '1', page_size: '10', limit: '10', days: '7', k: '3', keyword: '赤霉', q: '赤霉', disease: '赤霉病', city: '34.7466,113.6254', name: '赤霉病', status: 'all', kind: 'logs', scope: 'all', refresh: '0', full: '1' };

function buildUrl(p) {
  let u = p.replace(/\{([^}]+)\}/g, (_, k) => encodeURIComponent(SAMPLE[k] ?? '1'));
  const ops = OA.paths[p].get;
  const qs = [];
  for (const prm of (ops.parameters || [])) {
    if (prm.in !== 'query') continue;
    const isReq = !!prm.required;
    if (isReq) qs.push([prm.name, QUERY_SAMPLES[prm.name] ?? '1']);
    else if (QUERY_SAMPLES[prm.name] && /^(page|page_size|limit)$/.test(prm.name)) qs.push([prm.name, QUERY_SAMPLES[prm.name]]);
  }
  return 'http://127.0.0.1:4173' + u + (qs.length ? '?' + qs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '');
}

const results = [];
let idx = 0;
const CONCURRENCY = 6;
async function worker(role) {
  const token = tokens[role];
  while (idx < paths.length) {
    const my = idx++;
    const p = paths[my];
    const url = buildUrl(p);
    const t0 = Date.now();
    let status = 0, ok = false, len = 0, ct = '', bodyHead = '';
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: ctrl.signal });
      clearTimeout(timer);
      status = r.status; ct = r.headers.get('content-type') || '';
      const text = await r.text();
      len = text.length; bodyHead = text.slice(0, 120);
      try { JSON.parse(text); ok = true; } catch {}
    } catch (e) { bodyHead = String(e?.message || e).slice(0, 100); }
    const ms = Date.now() - t0;
    // “通用空壳回退”特征（server.mjs 兜底）
    const fallback = bodyHead.includes('"running":false') && bodyHead.includes('"counts":{}');
    results.push({ role, path: p, status, json: ok, ms, bytes: len, ct: ct.split(';')[0], fallback, head: bodyHead.slice(0, 100) });
    if (status >= 500 || status === 0 || !ok) console.log('!!', status, ms + 'ms', p, '->', bodyHead.slice(0, 90));
  }
}
await worker('admin');
results.sort((a, b) => a.path.localeCompare(b.path));
const out = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/qa';
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(out + '/api_sweep.json', JSON.stringify(results, null, 2));
const hist = {}; for (const r of results) hist[r.status] = (hist[r.status] || 0) + 1;
console.log('TOTAL', results.length, 'STATUS', JSON.stringify(hist), 'fallbacks', results.filter(r => r.fallback).length);
const nonOk = results.filter(r => r.status >= 400);
console.log('>=400 count', nonOk.length, JSON.stringify(nonOk.slice(0, 20).map(r => [r.status, r.path])));
console.log('fallbacks:', JSON.stringify(results.filter(r => r.fallback).map(r => r.path).slice(0, 40)));
const slow = results.filter(r => r.ms > 3000).sort((a, b) => b.ms - a.ms).slice(0, 12);
console.log('slowest:', JSON.stringify(slow.map(r => [r.ms + 'ms', r.path])));
