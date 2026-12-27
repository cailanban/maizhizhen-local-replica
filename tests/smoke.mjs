// 麦智诊本地复刻 · API 契约冒烟测试（零依赖，Node 20+ 内置 fetch）
// 用法：先启动服务 npm start，再执行 npm run test:smoke
const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
let pass = 0, fail = 0;
const failures = [];

async function req(method, path, { token, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (raw) payload = raw;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
  return { status: res.status, data, ct };
}
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

async function login(username, password = '123456') {
  const r = await req('POST', '/api/auth/login/password', { body: { username, password } });
  return r.data?.access_token;
}

console.log(`[smoke] base = ${BASE}`);

// 1. 健康与公开数据
{
  const h = await req('GET', '/api/health');
  ok('GET /api/health 返回 ok', h.status === 200 && (h.data?.status || h.data?.ok) !== undefined, JSON.stringify(h.data));
  const s = await req('GET', '/api/public/stats');
  ok('GET /api/public/stats 含真实统计（11 类检测/62 病种/559 图谱节点/演示账号）', s.status === 200 && s.data?.detect_classes === 11 && s.data?.knowledge_diseases === 62 && s.data?.graph_nodes >= 500 && Array.isArray(s.data?.demo_accounts) && s.data.demo_accounts.length === 3);
  const me = await req('GET', '/api/auth/me');
  ok('未登录访问 /api/auth/me 返回 401', me.status === 401);
  const oa = await req('GET', '/openapi.json');
  ok('GET /openapi.json 可读且端点 >200', oa.status === 200 && Object.keys(oa.data?.paths || {}).length > 200);
}

// 2. 三角色登录与权限范围
const tokens = {
  farmer: await login('farmer'),
  station: await login('station'),
  admin: await login('admin'),
};
const roleAlias = { farmer: 'farmer', station: 'nongjizhan', admin: 'admin' };
for (const [role, tok] of Object.entries(tokens)) {
  const me = await req('GET', '/api/auth/me', { token: tok });
  ok(`${role} 登录并 /api/auth/me 角色正确`, !!tok && me.status === 200 && me.data?.role === roleAlias[role], JSON.stringify(me.data).slice(0, 120));
}
{
  const bad = await req('POST', '/api/auth/login/password', { body: { username: 'farmer', password: 'wrong' } });
  ok('错误密码返回 401', bad.status === 401);
}

// 3. 病害知识库与检测
{
  const ds = await req('GET', '/api/detect/diseases', { token: tokens.farmer });
  ok('GET /api/detect/diseases 返回完整病种列表（≥58 条）', Array.isArray(ds.data) && ds.data.length >= 58, `实际 ${ds.data?.length}`);
  const det = await req('GET', '/api/detect/disease/赤霉病', { token: tokens.farmer });
  ok('GET /api/detect/disease/赤霉病 有推荐药剂与亩用量', det.status === 200 && !!det.data?.recommend_chemical && Array.isArray(det.data?.dosage));
  const mock = JSON.parse(JSON.stringify({ image_id: 'sample_15_rust_leaf.jpg', mode: 'all' }));
  const upload = await req('POST', '/api/detect/', { token: tokens.farmer, body: mock });
  ok('POST /api/detect/ 真实 YOLO 推理返回检测结果与引擎', upload.status === 200 && Array.isArray(upload.data?.detections) && String(upload.data?.engine || '').startsWith('yolov8') && typeof upload.data?.lesion_count === 'number', JSON.stringify(upload.data).slice(0, 160));
  const hist = await req('GET', '/api/history/detections?page=1&page_size=10', { token: tokens.farmer });
  ok('GET /api/history/detections 分页含 items/total', hist.status === 200 && Array.isArray(hist.data?.items) && typeof hist.data?.total === 'number' && hist.data.total > 0);
  const stats = await req('GET', '/api/history/stats?days=30', { token: tokens.farmer });
  ok('GET /api/history/stats 含 total/trend', stats.status === 200 && Array.isArray(stats.data?.trend) && stats.data?.total >= 0);
}

// 4. 循证问答 JSON 与 SSE
{
  const ask = await req('POST', '/api/qa/ask', { token: tokens.farmer, body: { question: '小麦锈病怎么防治？', disease_context: '锈病', model: 'deepseek/deepseek-flash' } });
  ok('POST /api/qa/ask 真实大模型 RAG 返回回答与图谱来源', ask.status === 200 && typeof ask.data?.answer === 'string' && ask.data.answer.length > 20 && String(ask.data?.model || '').startsWith('deepseek/') && Array.isArray(ask.data?.references) && ask.data.references.length > 0, JSON.stringify(ask.data).slice(0, 160));
  const sse = await req('POST', '/api/qa/stream', { token: tokens.farmer, body: { question: '蚜虫怎么防治？', model: 'deepseek/deepseek-flash' } });
  ok('POST /api/qa/stream 为 text/event-stream 且含 token/done', sse.status === 200 && sse.ct.includes('text/event-stream') && sse.data.includes('event: token') && sse.data.includes('event: done'));
}

// 5. 气象与防治指南
{
  const cmp = await req('GET', '/api/weather/compare?city=34.75,113.63', { token: tokens.farmer });
  ok('GET /api/weather/compare 为真实 Open-Meteo 实况与 64 病种风险', cmp.status === 200 && cmp.data?.mode === 'real' && cmp.data?.real === true && typeof cmp.data?.current?.temperature === 'number' && Array.isArray(cmp.data?.items) && cmp.data.items.length >= 60);
  const risk = await req('GET', '/api/weather/risk?disease=赤霉病&city=34.75,113.63', { token: tokens.farmer });
  ok('GET /api/weather/risk 用真实预报计算逐日风险与窗口', risk.status === 200 && risk.data?.real === true && risk.data?.disease === '赤霉病' && Array.isArray(risk.data?.daily_risk) && risk.data.daily_risk.length >= 8 && Array.isArray(risk.data?.spray_windows));
}

// 6. 地块 CRUD
{
  const created = await req('POST', '/api/plots', { token: tokens.farmer, body: { name: '冒烟测试地块', area_mu: 66, region: '河南省郑州市', crop: '小麦' } });
  const pid = created.data?.id || created.data?.plot?.id;
  ok('POST /api/plots 新建地块', created.status === 200 && !!pid);
  const list = await req('GET', '/api/plots?page=1&page_size=100', { token: tokens.farmer });
  ok('GET /api/plots 列表包含新建地块', list.status === 200 && list.data?.items?.some(p => p.id === pid));
  const updated = await req('PUT', `/api/plots/${pid}`, { token: tokens.farmer, body: { variety: '郑麦 136', area_mu: 88 } });
  ok('PUT /api/plots/:id 更新成功', updated.status === 200 && Number(updated.data?.area_mu) === 88);
  const summary = await req('GET', `/api/plots/${pid}/summary`, { token: tokens.farmer });
  ok('GET /api/plots/:id/summary 返回汇总', summary.status === 200 && summary.data?.plot_id === pid);
}

// 7. 农事问诊全流程
{
  const t = await req('POST', '/api/consult/threads', { token: tokens.farmer, body: { title: '冒烟测试工单', symptom: '叶片有黄色小点', crop: '小麦', plot_id: 1 } });
  const tid = t.data?.id || t.data?.thread?.id;
  ok('POST /api/consult/threads 创建工单', t.status === 200 && !!tid);
  const msg = await req('POST', `/api/consult/threads/${tid}/messages`, { token: tokens.farmer, body: { body: '补充：昨天傍晚浇过水' } });
  ok('POST 工单留言成功', msg.status === 200 && msg.data?.ok === true);
  const claim = await req('POST', `/api/consult/threads/${tid}/claim`, { token: tokens.station });
  ok('农技站接单成功', claim.status === 200 && claim.data?.status === 'claimed', JSON.stringify(claim.data));
  const detail = await req('GET', `/api/consult/threads/${tid}`, { token: tokens.station });
  ok('GET 工单详情含两条留言', detail.status === 200 && detail.data?.messages?.length >= 2);
  const closed = await req('POST', `/api/consult/threads/${tid}/close`, { token: tokens.station, body: { note: '已指导用药' } });
  ok('农技站结束服务', closed.status === 200 && closed.data?.ok === true);
  const summary = await req('GET', '/api/consult/summary', { token: tokens.station });
  ok('GET /api/consult/summary 返回计数', summary.status === 200 && typeof summary.data?.total === 'number');
}

// 8. 标注工作台与学习飞轮
{
  const pool = await req('GET', '/api/history/pool?status=pending&limit=50', { token: tokens.station });
  ok('GET /api/history/pool 返回样本池数组', pool.status === 200 && Array.isArray(pool.data));
  const target = pool.data[0];
  if (target) {
    const ann = await req('POST', '/api/learning/annotate', { token: tokens.station, body: { pool_id: target.id, disease_type: '锈病', note: '冒烟复核' } });
    ok('POST /api/learning/annotate 提交标注', ann.status === 200 && ann.data?.ok === true);
  }
  const ov = await req('GET', '/api/learning/overview?light=1', { token: tokens.station });
  ok('GET /api/learning/overview 含 visible 计数', ov.status === 200 && ov.data?.visible && typeof ov.data.visible.all === 'number');
  const ms = await req('GET', '/api/learning/models?limit=20', { token: tokens.station });
  ok('GET /api/learning/models 含 items/env', ms.status === 200 && Array.isArray(ms.data?.items) && ms.data?.env);
}

// 9. 防治调度与运营分析（农技站/管理员）
{
  const dec = await req('GET', '/api/insight/decision?days=90&delay_days=0&price=2.4', { token: tokens.station });
  ok('GET /api/insight/decision 含 decisions/summary/simulation', dec.status === 200 && Array.isArray(dec.data?.decisions) && dec.data.decisions.length > 0 && dec.data?.summary?.plot_count > 0 && dec.data?.simulation?.remaining_loss_yuan !== undefined);
  const ask = await req('POST', '/api/insight/ask', { token: tokens.admin, body: { question: '平台运行总览', days: 30 } });
  ok('POST /api/insight/ask 返回结论/指标/图表', ask.status === 200 && Array.isArray(ask.data?.conclusions) && Array.isArray(ask.data?.metrics) && !!ask.data?.chart);
  const task = await req('POST', '/api/insight/decision/task', { token: tokens.station, body: { plot_id: 1, disease: '锈病', priority: 'P0', chemical: '戊唑醇', window: '明天上午', steps: [] } });
  ok('POST /api/insight/decision/task 下发防治工单', task.status === 200 && task.data?.ok === true && !!task.data?.thread_id);
}

// 10. AI 能力中枢 / 安全中心 / 模型网关 / 系统管理
{
  const hub = await req('GET', '/api/ai-hub/overview', { token: tokens.admin });
  ok('GET /api/ai-hub/overview 含 modules/engines/真实模型指标', hub.status === 200 && Array.isArray(hub.data?.modules) && hub.data.modules.length >= 5 && Array.isArray(hub.data?.engines) && typeof hub.data?.model?.mAP50 === 'number');
  const sec = await req('GET', '/api/security-center/overview', { token: tokens.admin });
  ok('GET /api/security-center/overview 含 controls/risk/accounts/audit/trend', sec.status === 200 && sec.data?.controls?.length === 8 && !!sec.data?.risk && !!sec.data?.audit);
  const llm = await req('GET', '/api/admin/llm', { token: tokens.admin });
  ok('GET /api/admin/llm DeepSeek 三模型角色真实探测', llm.status === 200 && Array.isArray(llm.data?.providers) && !!llm.data?.roles?.main && llm.data?.roles?.main?.active === true && String(llm.data?.roles?.main?.entry || '').startsWith('deepseek/'));
  const qm = await req('GET', '/api/qa/models', { token: tokens.admin });
  ok('GET /api/qa/models 列出 DeepSeek 模型并真实探测', qm.status === 200 && Array.isArray(qm.data?.models) && qm.data.models.some(m => m.provider === 'deepseek' && m.configured));
  const re = await req('GET', '/api/ai-hub/retrieval-eval?k=3&limit=15', { token: tokens.admin });
  ok('GET /api/ai-hub/retrieval-eval 为真实图谱检索评测（hybrid+tfidf）', re.status === 200 && typeof re.data?.hit_rate === 'number' && !!re.data?.modes?.hybrid && !!re.data?.modes?.tfidf);
  const gnn = await req('GET', '/api/admin/gnn/status', { token: tokens.admin });
  ok('GET /api/admin/gnn/status 返回真实图谱节点/关系数', gnn.status === 200 && gnn.data?.nodes >= 500 && gnn.data?.relations >= 700);
  const sum = await req('GET', '/api/admin/summary', { token: tokens.admin });
  ok('GET /api/admin/summary 返回关键统计', sum.status === 200 && typeof sum.data?.user_total === 'number' && typeof sum.data?.detection_total === 'number');
}

// 11. 无人机巡检与政策
{
  const ov = await req('GET', '/api/uav/overview', { token: tokens.station });
  ok('GET /api/uav/overview 含 frames_total 与汇总', ov.status === 200 && typeof ov.data?.frames_total === 'number' && typeof ov.data?.sorties_total === 'number');
  const ms = await req('GET', '/api/uav/missions?page=1&page_size=100', { token: tokens.station });
  ok('GET /api/uav/missions 返回任务列表', ms.status === 200 && Array.isArray(ms.data?.items) && ms.data.items.length >= 3);
  const rp = await req('GET', '/api/uav/mission/1', { token: tokens.station });
  ok('GET /api/uav/mission/1 含 frames/lesions/position_summary', rp.status === 200 && Array.isArray(rp.data?.frames) && Array.isArray(rp.data?.lesions) && typeof rp.data?.position_summary?.distinct_region_codes === 'number');
  const pol = await req('GET', '/api/policies?keyword=赤霉', { token: tokens.farmer });
  ok('GET /api/policies 关键词过滤有效', pol.status === 200 && Array.isArray(pol.data?.items) && pol.data.items.length > 0);
  const fb = await req('POST', '/api/feedback', { token: tokens.farmer, body: { category: '功能建议', content: '冒烟测试反馈' } });
  ok('POST /api/feedback 提交反馈', fb.status === 200 && fb.data?.ok === true);
}

console.log(`\n[smoke] 通过 ${pass} 项，失败 ${fail} 项`);
if (fail) { console.log('失败项：'); failures.forEach(f => console.log(' - ' + f)); process.exit(1); }
