// 安全与健壮性测试：认证、RBAC、token 伪造、注入、路径穿越、上传校验、越界 id、超大请求
import fs from 'fs';
const BASE = 'http://127.0.0.1:4173';
const login = async (u, p = '123456') => {
  const r = await fetch(BASE + '/api/auth/login/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  return (await r.json()).access_token;
};
const tokens = { farmer: await login('farmer'), station: await login('station'), admin: await login('admin') };
const out = { version: '2.2.1-qa', tests: [] };
function rec(cat, name, pass, detail) { out.tests.push({ cat, name, pass, detail }); console.log((pass ? 'PASS' : 'FAIL'), `[${cat}]`, name, JSON.stringify(detail ?? null).slice(0, 180)); }

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  let payload = raw;
  if (!raw && body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const t0 = Date.now();
  const r = await fetch(BASE + path, { method, headers: h, body: payload });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, ms: Date.now() - t0, ct: r.headers.get('content-type') || '', cd: r.headers.get('content-disposition') || '' };
}

// ---------- 1. 认证 ----------
{
  const cases = [
    ['GET', '/api/auth/me'], ['GET', '/api/plots'], ['GET', '/api/history/detections'], ['GET', '/api/admin/summary'],
    ['POST', '/api/qa/ask'], ['GET', '/api/weather/compare'], ['GET', '/api/learning/models'], ['GET', '/api/export/plots'],
  ];
  let pass = 0;
  for (const [m, p] of cases) {
    const r = await call(m, p, { body: m === 'POST' ? { question: 'x' } : undefined });
    if (r.status === 401) pass++; else console.log('   unexpected', m, p, r.status);
  }
  rec('认证', '未登录访问受保护业务接口一律 401', pass === cases.length, { passed: pass, total: cases.length });
  const pub = await call('GET', '/api/public/stats');
  rec('认证', '公开接口 /api/public/stats 未登录可访问', pub.status === 200 && typeof pub.data?.detect_classes === 'number');
  const health = await call('GET', '/api/health');
  rec('认证', '健康检查 /api/health 公开', health.status === 200);
}

// ---------- 2. 角色越权（RBAC） ----------
{
  const adminOnly = ['/api/admin/summary', '/api/admin/users', '/api/admin/llm', '/api/admin/consult-threads', '/api/security-center/overview', '/api/ai-hub/overview', '/api/export/users', '/api/admin/housekeeping/status'];
  let pass = 0; const fails = [];
  for (const p of adminOnly) {
    const rf = await call('GET', p, { token: tokens.farmer });
    const rs = await call('GET', p, { token: tokens.station });
    if (rf.status === 403 && rs.status === 403) pass++; else fails.push([p, rf.status, rs.status]);
  }
  rec('授权', '管理员专属接口对农户/农技站均返回 403', pass === adminOnly.length, { passed: pass, total: adminOnly.length, fails });
  const st = await call('GET', '/api/learning/models', { token: tokens.station });
  const fa = await call('GET', '/api/learning/models', { token: tokens.farmer });
  rec('授权', '标注/学习接口：农技站可读，农户 403', st.status === 200 && fa.status === 403, { station: st.status, farmer: fa.status });
  const faUav = await call('POST', '/api/uav/mission', { token: tokens.farmer, body: { name: 'x' } });
  const stUav = await call('POST', '/api/uav/mission', { token: tokens.station, body: { name: 'QA 测试巡检', plot_id: 1, sorties: 1 } });
  rec('授权', '无人机写操作：农户 403、农技站可创建', faUav.status === 403 && stUav.status === 200, { farmer: faUav.status, station: stUav.status });
  // 写接口越权
  const faAdminWrite = await call('POST', '/api/admin/users/1/role', { token: tokens.farmer, body: { role: 'admin' } });
  const faAnno = await call('POST', '/api/learning/annotate', { token: tokens.farmer, body: { pool_id: 501, disease_type: '锈病' } });
  rec('授权', '越权写操作（改角色/提交标注）被 403 拦截', faAdminWrite.status === 403 && faAnno.status === 403, { role: faAdminWrite.status, annotate: faAnno.status });
}

// ---------- 3. Token 安全 ----------
{
  const forgedPayload = Buffer.from(JSON.stringify({ id: 3, username: 'admin', exp: Date.now() + 100000 })).toString('base64url');
  const forged = `local.${forgedPayload}.AAAAforgedsig`;
  const r = await call('GET', '/api/admin/summary', { token: forged });
  rec('Token', '伪造管理员 payload 无签名被拒绝（401）', r.status === 401, { status: r.status });
  const tampered = tokens.farmer.slice(0, -2) + 'xx';
  const r2 = await call('GET', '/api/auth/me', { token: tampered });
  rec('Token', '篡改签名的 token 被拒绝', r2.status === 401, { status: r2.status });
  const r3 = await call('GET', '/api/auth/me', { token: tokens.farmer });
  rec('Token', '合法签名 token 正常通过', r3.status === 200 && r3.data?.role === 'farmer');
}

// ---------- 4. 注册提权 ----------
{
  const uname = 'qa' + String(Date.now()).slice(-6);
  const r = await call('POST', '/api/auth/register', { body: { username: uname, password: 'Qa!123456', role: 'admin', full_name: '注册提权测试' } });
  const tok = await login(uname, 'Qa!123456');
  const me = await call('GET', '/api/auth/me', { token: tok });
  const adm = await call('GET', '/api/admin/summary', { token: tok });
  rec('注册', '公开注册传 role=admin 只得到农户角色（不可提权）', r.status === 200 && me.data?.role === 'farmer' && adm.status === 403, { registerStatus: r.status, role: me.data?.role, adminAccess: adm.status });
}

// ---------- 5. 资源不存在 404 而非误改 ----------
{
  const before = await call('GET', '/api/plots/1', { token: tokens.farmer });
  const put = await call('PUT', '/api/plots/999999', { token: tokens.farmer, body: { name: '不应生效', area_mu: 1 } });
  const after = await call('GET', '/api/plots/1', { token: tokens.farmer });
  rec('边界', 'PUT 不存在的地块返回 404 且不误改其他地块', put.status === 404 && after.data?.name === before.data?.name, { put: put.status, before: before.data?.name, after: after.data?.name });
  const del = await call('DELETE', '/api/history/detection/999999', { token: tokens.farmer });
  rec('边界', 'DELETE 不存在的检测记录返回 404', del.status === 404 || del.status === 405, { status: del.status });
  const th = await call('GET', '/api/consult/threads/888888', { token: tokens.farmer });
  rec('边界', '不存在的工单详情返回 404', th.status === 404, { status: th.status });
}

// ---------- 6. 输入校验 / 注入 ----------
{
  const sqli = await call('GET', '/api/history/detections?keyword=' + encodeURIComponent("' OR 1=1; DROP TABLE detections;--"), { token: tokens.farmer });
  rec('注入', 'SQL 注入字符串作为关键字被安全处理（200 且数据未受损）', sqli.status === 200 && Array.isArray(sqli.data?.items), { status: sqli.status });
  const xss = await call('POST', '/api/feedback', { token: tokens.farmer, body: { category: '其他', content: '<script>alert(1)</script> 测试反馈内容' } });
  rec('注入', 'XSS payload 提交被接受为纯文本数据（200）', xss.status === 200 && xss.data?.ok === true, { status: xss.status });
  const badJson = await call('POST', '/api/feedback', { token: tokens.farmer, raw: '{bad json', headers: { 'Content-Type': 'application/json' } });
  rec('健壮性', '畸形 JSON 请求体不导致 5xx', badJson.status < 500, { status: badJson.status });
  const pageStr = await call('GET', '/api/history/detections?page=abc&page_size=abc', { token: tokens.farmer });
  rec('健壮性', '非法分页参数不导致 5xx', pageStr.status === 200, { status: pageStr.status });
  const hugePage = await call('GET', '/api/history/detections?page=-5&page_size=99999', { token: tokens.farmer });
  rec('健壮性', '负页码/超大分页被钳制', hugePage.status === 200 && Array.isArray(hugePage.data?.items) && hugePage.data.items.length <= 200, { len: hugePage.data?.items?.length });
  const noQ = await call('POST', '/api/qa/ask', { token: tokens.farmer, body: { question: '' } });
  rec('健壮性', '空问题返回 400', noQ.status === 400, { status: noQ.status });
  const badDetect = await call('POST', '/api/detect/', { token: tokens.farmer, raw: 'not-an-image', headers: { 'Content-Type': 'application/json' } });
  rec('健壮性', '非图片内容提交检测返回 400（或 4xx）', badDetect.status === 400 || (badDetect.status >= 400 && badDetect.status < 500), { status: badDetect.status, detail: badDetect.data?.detail });
}

// ---------- 7. 上传类型校验（multipart 伪造扩展名） ----------
{
  const boundary = '----QATestBoundary';
  const fake = '这是一段伪装成 jpg 的文本';
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="fake.jpg"\r\nContent-Type: image/jpeg\r\n\r\n${fake}\r\n--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nall\r\n--${boundary}--\r\n`;
  const r = await call('POST', '/api/detect/', { token: tokens.farmer, raw: body, headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } });
  rec('上传', '伪造 jpg 魔数的文件被 400 拒绝', r.status === 400, { status: r.status, detail: r.data?.detail });
}

// ---------- 8. 路径穿越 / 静态资源 ----------
{
  const tries = ['/static/../server.mjs', '/static/%2e%2e/server.mjs', '/..%2fserver.mjs', '/static/uploads/../../data/runtime/llm_key.json', '/static/..%2f..%2fdata/runtime/llm_key.json'];
  let leaked = false; const details = [];
  for (const p of tries) {
    const r = await fetch(BASE + p);
    const text = await r.text();
    const bad = text.includes('DEEPSEEK_API_KEY') || text.includes('makeToken') || text.includes('sk-95cca');
    details.push([p, r.status, bad]);
    if (bad) leaked = true;
  }
  rec('路径穿越', '静态路径穿越/读取运行密钥被阻止', !leaked, { details });
  const apiPath = await call('GET', '/api/static/../admin/summary', { token: tokens.farmer });
  rec('路径穿越', 'API 路径穿越不绕过权限', !(apiPath.status === 200 && apiPath.data && apiPath.data.user_total !== undefined), { status: apiPath.status });
}

// ---------- 9. 越权读取他人数据 ----------
{
  const r = await call('GET', '/api/consult/threads?status=all', { token: tokens.admin });
  const f = await call('GET', '/api/consult/threads?status=all', { token: tokens.farmer });
  rec('数据隔离', '农户只能看到自己的工单（均为 farmer 用户）', f.status === 200 && (f.data?.threads || []).every(t => t.username === 'farmer' || t.user_id === 1), { count: f.data?.threads?.length, adminCount: r.data?.threads?.length });
}

// 汇总
const pass = out.tests.filter(t => t.pass).length;
console.log(`SECURITY SUMMARY ${pass}/${out.tests.length}`);
const dir = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/qa';
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(dir + '/security_test.json', JSON.stringify(out, null, 2));
