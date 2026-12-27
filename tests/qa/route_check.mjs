import { chromium } from 'playwright-core';
import fs from 'fs';
const base = 'http://127.0.0.1:4173';
const out = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/final_route_check_v2';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const plans = {
  farmer: { u: 'farmer', routes: ['/', '/detect', '/consult', '/weather', '/history', '/knowledge', '/security', '/policy-home', '/policy', '/settings-home', '/profile', '/plots', '/geo-archive'] },
  station: { u: 'station', routes: ['/', '/detect', '/consult', '/dispatch', '/history', '/knowledge', '/annotate', '/policy-home', '/policy', '/settings-home', '/profile', '/uav-service', '/uav', '/uav-report/1', '/plots', '/geo-archive'] },
  admin: { u: 'admin', routes: ['/', '/chat', '/history', '/ai-hub', '/security-center', '/security', '/policy-home', '/policy', '/policy-admin', '/llm', '/settings-home', '/admin', '/admin/threads', '/profile', '/uav-service', '/uav', '/uav-report/1', '/plots', '/geo-archive'] },
};
const report = [];
for (const [role, cfg] of Object.entries(plans)) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' });
  const auth = await (await ctx.request.post(base + '/api/auth/login/password', { data: { username: cfg.u, password: '123456' } })).json();
  const me = await (await ctx.request.get(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + auth.access_token } })).json();
  await ctx.addInitScript(({ auth, me }) => { localStorage.setItem('token', auth.access_token); localStorage.setItem('user', JSON.stringify(me)); localStorage.setItem('mz_guided:' + me.username, '1'); localStorage.setItem('mz_model', 'deepseek/deepseek-flash'); }, { auth, me });
  const page = await ctx.newPage();
  let apiFails = [], cons = [], errs = [], navigated = false;
  page.on('response', r => { if (r.url().startsWith(base + '/api/') && r.status() >= 400) apiFails.push(r.status() + ' ' + new URL(r.url()).pathname); });
  page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error' && (m.text().includes('麦智诊') || m.text().includes('TypeError'))) cons.push(m.text().slice(0, 300)); });
  for (const route of cfg.routes) {
    apiFails = []; cons = []; errs = [];
    if (!navigated) { await page.goto(base + '/#' + route, { waitUntil: 'domcontentloaded' }); navigated = true; }
    else { await page.evaluate(h => { location.hash = h; }, route); }
    await page.waitForTimeout(2600);
    const name = route === '/' ? 'home' : route.slice(1).replaceAll('/', '_');
    await page.screenshot({ path: `${out}/${role}_${name}.png`, timeout: 12000 }).catch(() => {});
    const text = (await page.locator('body').innerText()).replace(/\n{3,}/g, '\n\n');
    fs.writeFileSync(`${out}/${role}_${name}.txt`, text);
    const errToast = text.includes('界面出现了一点问题') || text.includes('加载失败') || text.includes('数据没取到') || text.includes('加载异常');
    const item = { role, route, hash: page.url().split('#')[1], textLen: text.length, errToast, apiFails: [...new Set(apiFails)], cons, errs };
    report.push(item);
    fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
    console.log(`${role.padEnd(8)} ${route.padEnd(16)} hash=${String(item.hash).padEnd(16)} len=${String(text.length).padEnd(5)} toast=${errToast} apiFail=${item.apiFails.length} cons=${cons.length} errs=${errs.length}`);
  }
  await ctx.close();
}
await browser.close();
const bad = report.filter(r => r.errToast || r.apiFails.length || r.cons.length || r.errs.length);
console.log('TOTAL', report.length, 'BAD', bad.length);
if (bad.length) console.log(JSON.stringify(bad, null, 1).slice(0, 1500));
