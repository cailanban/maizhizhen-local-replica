// 扩展业务流程端到端测试（浏览器）
import { chromium } from 'playwright-core';
import fs from 'fs';
const base = 'http://127.0.0.1:4173';
const outDir = '/Users/jxy/Documents/Trae-CN/temp_20261227_01/evidence/qa';
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const report = { version: '2.2.1-qa', tests: [] };
function rec(name, ok, detail) { report.tests.push({ name, ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail ?? null).slice(0, 200)); fs.writeFileSync(outDir + '/e2e_business.json', JSON.stringify(report, null, 2)); }

async function openPage(user, route) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block', acceptDownloads: true });
  const auth = await (await ctx.request.post(base + '/api/auth/login/password', { data: { username: user, password: '123456' } })).json();
  const me = await (await ctx.request.get(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + auth.access_token } })).json();
  await ctx.addInitScript(({ auth, me }) => { localStorage.setItem('token', auth.access_token); localStorage.setItem('user', JSON.stringify(me)); localStorage.setItem('mz_guided:' + me.username, '1'); localStorage.setItem('mz_model', 'deepseek/deepseek-flash'); }, { auth, me });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 160)));
  page.on('response', r => { if (r.url().startsWith(base + '/api/') && r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.goto(base + '/#' + route, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(1800);
  return { ctx, page, errors };
}

// 1. 地块档案导出 CSV
try {
  const { ctx, page, errors } = await openPage('farmer', '/plots');
  const dlP = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await page.getByRole('button', { name: /导出地块表/ }).click({ force: true });
  const dl = await dlP;
  let text = '';
  if (dl) { try { text = fs.readFileSync(await dl.path(), 'utf8'); } catch {} }
  rec('地块档案：导出地块表 CSV', !!dl && (text.includes('地块名称') || text.includes('郑东示范麦田')), { download: dl ? dl.suggestedFilename() : null, hasHeader: text.includes('地块名称'), len: text.length, errors });
  await ctx.close();
} catch (e) { rec('地块档案：导出地块表 CSV', false, String(e)); }

// 2. 诊断记录：详情弹窗 + 导出 CSV
try {
  const { ctx, page, errors } = await openPage('farmer', '/history');
  await page.getByRole('button', { name: /^\s*详情\s*$/ }).first().click({ force: true });
  await page.waitForTimeout(1500);
  const bodyTxt = await page.locator('body').innerText();
  const detailOk = /诊断结论|病害类型|处置建议|推荐/.test(bodyTxt) && (await page.locator('.el-dialog, .el-drawer').count()) > 0;
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  const dlP = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await page.getByRole('button', { name: /导出 CSV/ }).click({ force: true });
  const dl = await dlP;
  let csv = '';
  if (dl) { try { csv = fs.readFileSync(await dl.path(), 'utf8'); } catch {} }
  rec('诊断记录：详情弹窗 + 导出 CSV', detailOk && !!dl && csv.includes('病害类型'), { detailOk, download: dl ? dl.suggestedFilename() : null, csvHeader: csv.slice(0, 60).replace(/\n/g, ' | '), errors });
  await ctx.close();
} catch (e) { rec('诊断记录：详情弹窗 + 导出 CSV', false, String(e)); }

// 3. 防治调度（农技站）：生成防治工单
try {
  const { ctx, page, errors } = await openPage('station', '/dispatch');
  await page.waitForTimeout(1200);
  const btn = page.getByRole('button', { name: /生成防治工单/ }).first();
  const respP = page.waitForResponse(r => r.url().includes('/api/insight/decision/task') && r.request().method() === 'POST', { timeout: 15000 }).catch(() => null);
  await btn.click({ force: true });
  const rp = await respP;
  await page.waitForTimeout(1800);
  const t = await page.locator('body').innerText();
  rec('防治调度：下发防治工单并展示工单号', !!rp && rp.status() === 200 && /工单 #\d+/.test(t), { status: rp ? rp.status() : null, hasTicketNo: /工单 #\d+/.test(t), errors });
  await ctx.close();
} catch (e) { rec('防治调度：下发防治工单', false, String(e)); }

// 4. AI 中枢：运行检索评测（真实图谱评估）
try {
  const { ctx, page, errors } = await openPage('admin', '/ai-hub');
  await page.waitForTimeout(1200);
  const respP = page.waitForResponse(r => r.url().includes('/api/ai-hub/retrieval-eval'), { timeout: 15000 }).catch(() => null);
  await page.getByRole('button', { name: /运行评测/ }).click({ force: true });
  const rp = await respP;
  await page.waitForTimeout(1500);
  const t = await page.locator('body').innerText();
  const seeResult = /Recall|TF-IDF|融合|100%|93\.3%|86\.7%/.test(t) && !t.includes('点击运行，用当前知识库计算 Recall@k');
  rec('AI 能力中枢：运行检索评测并展示真实结果', !!rp && rp.status() === 200 && seeResult, { status: rp ? rp.status() : null, seeResult, errors });
  await ctx.close();
} catch (e) { rec('AI 能力中枢：运行检索评测', false, String(e)); }

// 5. 安全治理中心
try {
  const { ctx, page, errors } = await openPage('admin', '/security-center');
  await page.waitForTimeout(1500);
  const t = await page.locator('body').innerText();
  rec('安全治理中心：防护项 8/8 与登录态势渲染', t.includes('8 / 8') && (t.includes('登录成功率') || t.includes('登录受限标识')), { has88: t.includes('8 / 8'), errors });
  await ctx.close();
} catch (e) { rec('安全治理中心', false, String(e)); }

// 6. 模型网关（DeepSeek）
try {
  const { ctx, page, errors } = await openPage('admin', '/llm');
  await page.waitForTimeout(1500);
  const t = await page.locator('body').innerText();
  rec('模型网关：DeepSeek 已配 Key、三模型角色激活、实测通过', t.includes('三模型角色激活') && t.includes('3') && t.includes('实测通过'), { snippet: t.slice(-260).replace(/\n/g, ' | '), errors });
  await ctx.close();
} catch (e) { rec('模型网关', false, String(e)); }

// 7. 工单台账：查看详情（验证补齐的 /api/admin/consult-threads/{id}）
try {
  const { ctx, page, errors } = await openPage('admin', '/admin/threads');
  await page.waitForTimeout(800);
  const respP = page.waitForResponse(r => /\/api\/admin\/consult-threads\/\d+/.test(r.url()) && r.request().method() === 'GET', { timeout: 12000 }).catch(() => null);
  await page.getByRole('button', { name: /查看详情/ }).first().click({ force: true });
  const rp = await respP;
  await page.waitForTimeout(1500);
  const dlg = await page.locator('.el-dialog, .el-drawer').count();
  const dt = await page.locator('body').innerText();
  const ok = !!rp && rp.status() === 200 && dlg > 0 && /留言|对话|内容|详情/.test(dt);
  rec('工单台账：查看详情弹窗（补齐接口）', ok, { status: rp ? rp.status() : null, dialog: dlg, errors });
  await ctx.close();
} catch (e) { rec('工单台账：查看详情', false, String(e)); }

// 8. 系统管理：申请管理 / 资质档案箱页面（含材料图片接口）
try {
  const { ctx, page, errors } = await openPage('admin', '/admin');
  await page.getByText('申请管理', { exact: true }).first().click({ force: true });
  await page.waitForTimeout(2000);
  let t1 = await page.locator('body').innerText();
  await page.screenshot({ path: `${outDir}/admin_applications.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  const appsOk = t1.includes('王植保');
  await page.getByText('资质档案箱', { exact: true }).first().click({ force: true });
  await page.waitForTimeout(2200);
  const t2 = await page.locator('body').innerText();
  const arcsOk = t2.includes('赵农技') && t2.includes('安阳市植保站');
  let drawerOk = false;
  const viewBtn = page.getByRole('button', { name: /^\s*查看\s*$/ }).first();
  if (arcsOk && await viewBtn.count()) {
    await viewBtn.click({ force: true });
    await page.waitForTimeout(1600);
    const t3 = await page.locator('body').innerText();
    drawerOk = t3.includes('档案文件') && t3.includes('单位证明');
  }
  await page.screenshot({ path: `${outDir}/admin_archives.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('系统管理：申请管理/资质档案箱渲染与档案抽屉', appsOk && arcsOk && drawerOk, { appsOk, arcsOk, drawerOk, errors: errors.slice(0, 4) });
  await ctx.close();
} catch (e) { rec('系统管理：申请管理/资质档案箱', false, String(e)); }

// 9. 惠农政策：搜索与详情
try {
  const { ctx, page, errors } = await openPage('farmer', '/policy');
  const inp = page.locator('input').filter({ hasNot: page.locator('[type=hidden]') });
  const n = await inp.count();
  let target = null;
  for (let i = 0; i < n; i++) { const el = inp.nth(i); const ph = await el.getAttribute('placeholder').catch(() => ''); if (ph && /搜索|政策|关键词|标题/.test(ph)) { target = el; break; } }
  if (!target) target = inp.last();
  await target.fill('赤霉');
  await target.press('Enter');
  await page.waitForTimeout(2500);
  const t = await page.locator('body').innerText();
  const hit = t.includes('赤霉') && (t.includes('方案') || t.includes('防控') || t.includes('条'));
  rec('惠农政策：关键词搜索生效', hit, { inputPh: await target.getAttribute('placeholder'), snippet: t.slice(160, 360).replace(/\n/g, ' | '), errors });
  await ctx.close();
} catch (e) { rec('惠农政策：关键词搜索', false, String(e)); }

// 10. 病害图谱：搜索与打开详情
try {
  const { ctx, page, errors } = await openPage('farmer', '/knowledge');
  const inp = page.locator('input').first();
  const ph = await inp.getAttribute('placeholder').catch(() => '');
  await inp.fill('条锈');
  await page.waitForTimeout(2000);
  const t = await page.locator('body').innerText();
  await page.screenshot({ path: `${outDir}/knowledge_search.png`, fullPage: true, timeout: 15000 }).catch(() => {});
  rec('病害图谱：搜索条锈病并过滤结果', t.includes('条锈') && /条锈病/.test(t), { ph, snippet: t.slice(120, 360).replace(/\n/g, ' | '), errors });
  await ctx.close();
} catch (e) { rec('病害图谱：搜索', false, String(e)); }

// 11. 无人机巡检：任务→报告
try {
  const { ctx, page, errors } = await openPage('station', '/uav');
  const t0 = await page.locator('body').innerText();
  const repBtn = page.getByRole('button', { name: /查看报告/ }).first();
  await repBtn.click({ force: true });
  await page.waitForTimeout(2500);
  const t1 = await page.locator('body').innerText();
  rec('无人机巡检：任务列表→查看报告', t0.includes('巡检任务') && t1.includes('巡检结论') && t1.includes('巡检帧数'), { hash: page.url().split('#')[1], errors });
  await ctx.close();
} catch (e) { rec('无人机巡检：查看报告', false, String(e)); }

// 12. 健康检查：管理端模型指标接口与发布 guard（补齐接口）
try {
  const { ctx, page, errors } = await openPage('admin', '/ai-hub');
  // 直接通过页面所在浏览器上下文执行带 token 的请求
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const out = await page.evaluate(async (tok) => {
    const out = {};
    for (const [name, url] of [['kgstats', '/api/admin/kg/stats'], ['guard100', '/api/learning/models/100/guard'], ['housekeeping', '/api/admin/housekeeping/status'], ['regionSearch', '/api/region/search?keyword=' + encodeURIComponent('郑州')], ['regionChildren', '/api/region/children?parent_code=41'], ['gis', '/api/gis/overview'], ['exportUsers', '/api/export/users'], ['exportPlots', '/api/export/plots'], ['exportQa', '/api/export/qa']]) {
      try { const r = await fetch(url, { headers: { Authorization: 'Bearer ' + tok } }); const ct = r.headers.get('content-type') || ''; const text = await r.text(); out[name] = { status: r.status, ct: ct.split(';')[0], len: text.length, head: text.slice(0, 80) }; } catch (e) { out[name] = { err: String(e) }; }
    }
    return out;
  }, token);
  const ok = out.kgstats?.status === 200 && out.guard100?.status === 200 && out.housekeeping?.status === 200 && out.regionSearch?.status === 200 && /items/.test(out.regionSearch.head) && out.regionChildren?.status === 200 && out.gis?.status === 200 && out.exportUsers?.ct === 'text/csv' && out.exportPlots?.ct === 'text/csv' && out.exportQa?.ct === 'text/csv';
  rec('QA 补齐接口：KG 统计/模型 guard/维护状态/区划/导出 CSV 全链路', ok, out);
  await ctx.close();
} catch (e) { rec('QA 补齐接口检查', false, String(e)); }

await browser.close();
const pass = report.tests.filter(t => t.ok).length;
console.log(`BUSINESS SUMMARY ${pass}/${report.tests.length}`);
fs.writeFileSync(outDir + '/e2e_business.json', JSON.stringify(report, null, 2));
