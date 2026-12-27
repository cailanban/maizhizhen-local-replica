import { chromium } from 'playwright-core';
import fs from 'fs';
const base = 'http://127.0.0.1:4173';
const out = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/e2e_v2';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const report = { version: 'v2.2.0', tests: [] };
function rec(name, ok, detail) { report.tests.push({ name, ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail).slice(0, 220)); fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2)); }

async function rolePage(user, route) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' });
  const auth = await (await ctx.request.post(base + '/api/auth/login/password', { data: { username: user, password: '123456' } })).json();
  const me = await (await ctx.request.get(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + auth.access_token } })).json();
  await ctx.addInitScript(({ auth, me }) => {
    localStorage.setItem('token', auth.access_token);
    localStorage.setItem('user', JSON.stringify(me));
    localStorage.setItem('mz_guided:' + me.username, '1');
    localStorage.setItem('mz_model', 'deepseek/deepseek-flash');
  }, { auth, me });
  const page = await ctx.newPage();
  const pageErrs = []; const apiFail = [];
  page.on('pageerror', e => pageErrs.push(String(e)));
  page.on('response', r => { if (r.url().startsWith(base + '/api/') && r.status() >= 400) apiFail.push(`${r.status()} ${r.url().replace(base, '')}`); });
  await page.goto(base + '/#' + route, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(2000);
  return { ctx, page, pageErrs, apiFail };
}

// 1. 登录页演示账号一键填充 + 登录
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { localStorage.setItem('mz_model', 'deepseek/deepseek-flash'); });
  await page.goto(base + '/', { waitUntil: 'networkidle' }); await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/local_login.png` });
  await page.getByText(/^admin(\s|$)/).last().click({ force: true });
  await page.waitForTimeout(300);
  const uval = await page.locator('input').first().inputValue();
  await page.getByRole('button', { name: /登录平台/ }).click();
  await page.waitForTimeout(3500);
  rec('登录页演示账号一键填充并登录', uval === 'admin' && !page.url().includes('#/login'), { uval, finalUrl: page.url() });
  await ctx.close();
} catch (e) { rec('登录页演示账号', false, String(e)); }

// 2. 真实 YOLO 拍照诊断（样例图经浏览器真实上传）
try {
  const { ctx, page, pageErrs, apiFail } = await rolePage('farmer', '/detect');
  await page.getByRole('button', { name: /典型病斑样例/ }).click({ force: true });
  await page.waitForTimeout(900);
  await page.locator('text=锈病').last().click({ force: true });
  let t1 = '';
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(1500); t1 = await page.locator('body').innerText(); if (t1.includes('诊断结论')) break; }
  await page.screenshot({ path: `${out}/detect_result_local.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('典型样例真实 YOLO 推理出结果', t1.includes('诊断结论') && t1.includes('锈病') && t1.includes('模型置信'), { snippet: t1.slice(Math.max(0, t1.indexOf('诊断结论')), t1.indexOf('诊断结论') + 160).replace(/\n/g, ' | '), apiFail, pageErrs });
  const pbtn = page.getByRole('button', { name: /生成完整防治处方/ });
  if (await pbtn.count() && await pbtn.first().isEnabled().catch(() => false)) {
    const respP = page.waitForResponse(r => r.url().includes('/api/qa/ask') && r.request().method() === 'POST', { timeout: 60000 }).catch(() => null);
    await pbtn.first().click({ force: true });
    const rp = await respP;
    await page.waitForTimeout(7000);
    const t2 = await page.locator('body').innerText();
    await page.screenshot({ path: `${out}/prescription_local.png`, fullPage: true, timeout: 15000 }).catch(() => {});
    rec('生成完整防治处方（DeepSeek RAG）', !!rp && rp.status() === 200 && t2.length > t1.length + 50 && (t2.includes('防治') || t2.includes('药剂')), { qaStatus: rp ? rp.status() : null, lenDelta: t2.length - t1.length, apiFail });
  } else rec('生成完整防治处方按钮可用', false, { hasBtn: await pbtn.count() });
  await ctx.close();
} catch (e) { rec('拍照诊断流程', false, String(e)); }

// 3. 全局农技助手 SSE（DeepSeek 流式）
try {
  const { ctx, page, pageErrs, apiFail } = await rolePage('farmer', '/weather');
  const floatBtn = page.getByRole('button', { name: /农技助手|管理助手|接单助手/ }).last();
  await floatBtn.click({ force: true });
  await page.waitForTimeout(800);
  const n = await page.locator('textarea').count();
  let target = null;
  for (let i = 0; i < n; i++) { const l = page.locator('textarea').nth(i); if (await l.isVisible().catch(() => false)) target = l; }
  if (!target) throw new Error('no visible textarea');
  await target.fill('小麦锈病怎么防治？每亩用多少药？');
  const sendBtn = page.getByRole('button', { name: /发送|提问/ }).last();
  if (await sendBtn.count() && await sendBtn.isVisible().catch(() => false)) await sendBtn.click({ force: true }); else await target.press('Enter');
  let txt = '';
  for (let i = 0; i < 30; i++) { await page.waitForTimeout(1200); txt = await page.locator('body').innerText(); if (txt.includes('三唑酮') || txt.includes('戊唑醇')) break; }
  await page.screenshot({ path: `${out}/qa_assistant_sse.png`, timeout: 15000 }).catch(() => {});
  rec('农技助手抽屉 DeepSeek SSE 流式回答渲染', (txt.includes('三唑酮') || txt.includes('戊唑醇')) && txt.includes('每亩'), { len: txt.length, apiFail, pageErrs });
  await ctx.close();
} catch (e) { rec('农技助手 SSE', false, String(e)); }

// 4. 农事问诊留言
try {
  const { ctx, page, pageErrs, apiFail } = await rolePage('farmer', '/consult');
  await page.waitForTimeout(800);
  const ta = page.locator('textarea:visible').last();
  if (await ta.count()) {
    await ta.click(); await ta.type('已按建议在傍晚复查，准备明天上午施药。');
    const respP = page.waitForResponse(r => r.url().includes('/messages') && r.request().method() === 'POST', { timeout: 15000 }).catch(() => null);
    await ta.press('Enter');
    const rp = await respP;
    await page.waitForTimeout(1800);
    const after = await page.locator('body').innerText();
    rec('问诊详情发送回复', after.includes('已按建议在傍晚复查'), { status: rp ? rp.status() : null, apiFail, pageErrs });
  } else rec('问诊页可留言输入框', false, {});
  await ctx.close();
} catch (e) { rec('问诊回复', false, String(e)); }

// 5. 标注工作台
try {
  const { ctx, page, pageErrs, apiFail } = await rolePage('station', '/annotate');
  const t0 = await page.locator('body').innerText();
  const card = page.locator('.anno-card').first();
  if (await card.count()) await card.click({ force: true });
  await page.waitForTimeout(800);
  const sub = page.getByRole('button', { name: /提交标注|确认标注|提交/ }).last();
  if (await sub.count() && await sub.isVisible().catch(() => false)) { await sub.click({ force: true }); await page.waitForTimeout(2000); }
  const t1 = await page.locator('body').innerText();
  await page.screenshot({ path: `${out}/annotate_after_submit.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('标注工作台真实样本渲染与提交标注', !t0.includes('影像文件缺失') && /待标注 \d+/.test(t1), { snippet: t1.slice(t1.indexOf('标注工作台', 200), t1.indexOf('标注工作台', 200) + 120).replace(/\n/g, ' | '), apiFail });
  await ctx.close();
} catch (e) { rec('标注流程', false, String(e)); }

// 6. 管理员运营分析 + 真实天气页
try {
  const { ctx, page } = await rolePage('admin', '/chat');
  await page.waitForTimeout(3000);
  const t = await page.locator('body').innerText();
  await page.screenshot({ path: `${out}/admin_analysis.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('运营分析自动分析报告与指标图表', t.includes('高优先地块') || t.includes('近 30 天运行'), { len: t.length });
  await ctx.close();
} catch (e) { rec('运营分析', false, String(e)); }
try {
  const { ctx, page } = await rolePage('farmer', '/weather');
  await page.waitForTimeout(6000);
  const t = await page.locator('body').innerText();
  await page.screenshot({ path: `${out}/weather_real.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('防治指南真实 Open-Meteo 天气与风险', /℃/.test(t) && !t.includes('内置模拟') && (t.includes('Open-Meteo') || t.includes('风险')), { len: t.length });
  await ctx.close();
} catch (e) { rec('真实天气页', false, String(e)); }

await browser.close();
const pass = report.tests.filter(t => t.ok).length;
console.log(`SUMMARY ${pass}/${report.tests.length}`);
fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
