// 性能测试 + 多视口响应式检查
import { chromium } from 'playwright-core';
import fs from 'fs';
const base = 'http://127.0.0.1:4173';
const outDir = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/qa';
fs.mkdirSync(outDir, { recursive: true });
const result = { version: '2.2.1-qa', performance: {}, responsive: [] };

// ---------- A. 接口性能 ----------
async function timeIt(label, url, { token, method = 'GET', body } = {}, n = 8) {
  const times = []; const statuses = new Set();
  const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    try {
      const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
      statuses.add(r.status);
      await r.text();
    } catch { statuses.add(0); }
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p = (q) => Math.round(times[Math.min(times.length - 1, Math.floor(q * times.length))]);
  return { label, n, avg_ms: Math.round(times.reduce((s, x) => s + x, 0) / times.length), p50_ms: p(0.5), p95_ms: p(0.95), max_ms: Math.round(times[times.length - 1]), statuses: [...statuses] };
}
const login = async (u) => (await (await fetch(base + '/api/auth/login/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: '123456' }) })).json()).access_token;
const tokF = await login('farmer'); const tokA = await login('admin');
const perf = [];
perf.push(await timeIt('GET /api/public/stats', '/api/public/stats', {}, 12));
perf.push(await timeIt('POST /api/auth/login/password', '/api/auth/login/password', { method: 'POST', body: { username: 'farmer', password: '123456' } }, 8));
perf.push(await timeIt('GET /api/history/detections', '/api/history/detections?page=1&page_size=10', { token: tokF }, 12));
perf.push(await timeIt('GET /api/history/stats?days=30', '/api/history/stats?days=30', { token: tokF }, 10));
perf.push(await timeIt('GET /api/detect/diseases', '/api/detect/diseases', { token: tokF }, 10));
perf.push(await timeIt('GET /api/detect/disease/赤霉病', '/api/detect/disease/' + encodeURIComponent('赤霉病'), { token: tokF }, 10));
perf.push(await timeIt('GET /api/policies', '/api/policies', { token: tokF }, 10));
perf.push(await timeIt('GET /api/weather/compare (cached)', '/api/weather/compare?city=34.7466,113.6254', { token: tokF }, 5));
perf.push(await timeIt('GET /api/weather/risk (cached)', '/api/weather/risk?disease=' + encodeURIComponent('赤霉病') + '&city=34.7466,113.6254', { token: tokF }, 5));
perf.push(await timeIt('GET /api/plots', '/api/plots?page=1&page_size=20', { token: tokF }, 10));
perf.push(await timeIt('GET /api/ai-hub/overview', '/api/ai-hub/overview', { token: tokA }, 8));
perf.push(await timeIt('GET /api/qa/models (probe cached)', '/api/qa/models', { token: tokF }, 3));
perf.push(await timeIt('GET /api/ai-hub/retrieval-eval', '/api/ai-hub/retrieval-eval?k=3&limit=15', { token: tokA }, 5));
perf.push(await timeIt('GET /api/security-center/overview', '/api/security-center/overview', { token: tokA }, 6));
perf.push(await timeIt('POST /api/qa/ask (DeepSeek Flash)', '/api/qa/ask', { token: tokF, method: 'POST', body: { question: '小麦蚜虫用什么药？', model: 'deepseek/deepseek-flash' } }, 2));
perf.push(await timeIt('POST /api/detect/ (YOLO 真实推理, 样例)', '/api/detect/', { token: tokF, method: 'POST', body: { image_id: 'sample_15_rust_leaf.jpg', mode: 'all' } }, 3));
// 并发：30 个请求并发统计成功率
{
  const t0 = performance.now(); const rs = await Promise.all(Array.from({ length: 30 }, () => fetch(base + '/api/history/detections?page=1&page_size=10', { headers: { Authorization: 'Bearer ' + tokF } }).then(r => r.status).catch(() => 0)));
  result.performance.concurrency_30 = { ok: rs.filter(s => s === 200).length, total: 30, wall_ms: Math.round(performance.now() - t0) };
}
result.performance.endpoints = perf;
console.log('=== API PERFORMANCE ===');
for (const p of perf) console.log(String(p.p50_ms).padStart(6) + 'ms p50 | ' + String(p.p95_ms).padStart(6) + 'ms p95 | ' + p.label, JSON.stringify(p.statuses));
console.log('concurrency30:', JSON.stringify(result.performance.concurrency_30));

// ---------- B. 多视口响应式 ----------
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const viewports = [[1440, 1000, 'desktop'], [1024, 768, 'tablet'], [390, 844, 'mobile']];
async function check(role, route, v, w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block', isMobile: v === 'mobile', hasTouch: v === 'mobile' });
  if (role) {
    const auth = await (await ctx.request.post(base + '/api/auth/login/password', { data: { username: role, password: '123456' } })).json();
    const me = await (await ctx.request.get(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + auth.access_token } })).json();
    await ctx.addInitScript(({ auth, me }) => { localStorage.setItem('token', auth.access_token); localStorage.setItem('user', JSON.stringify(me)); localStorage.setItem('mz_guided:' + me.username, '1'); localStorage.setItem('mz_model', 'deepseek/deepseek-flash'); }, { auth, me });
  }
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 120)));
  const t0 = performance.now();
  await page.goto(base + '/#' + route, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(v === 'mobile' ? 2200 : 1800);
  const loadMs = Math.round(performance.now() - t0);
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
    bodyLen: document.body.innerText.length,
  })).catch(() => ({ scrollW: 0, innerW: 0, overflow: false, bodyLen: 0 }));
  const name = `${v}_${(role || 'anon')}_${route === '/' ? 'home' : route.slice(1).replace(/\//g, '_')}`;
  await page.screenshot({ path: `${outDir}/resp_${name}.png`, fullPage: false, timeout: 12000 }).catch(() => {});
  result.responsive.push({ viewport: v, role: role || 'anon', route, load_ms: loadMs, ...metrics, errs });
  await ctx.close();
}
const pages = [[null, '/login'], ['farmer', '/'], ['farmer', '/detect'], ['farmer', '/weather'], ['farmer', '/history'], ['farmer', '/knowledge'], ['farmer', '/plots'], ['admin', '/ai-hub']];
for (const [w, h, v] of viewports) {
  for (const [role, route] of pages) await check(role, route, v, w, h);
}
await browser.close();
console.log('=== RESPONSIVE ===');
for (const r of result.responsive) console.log(`${r.viewport.padEnd(7)} ${String(r.role).padEnd(6)} ${r.route.padEnd(10)} load=${r.load_ms}ms scrollW=${r.scrollW}/${r.innerW} overflow=${r.overflow} errs=${r.errs.length}`);
fs.writeFileSync(outDir + '/perf_responsive.json', JSON.stringify(result, null, 2));
