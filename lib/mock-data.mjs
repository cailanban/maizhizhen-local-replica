export function richMocks(ctx) {
  const { state, query, template, user, body } = ctx;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const today = now.slice(0, 10);
  const users = state.users.map((u) => ({
    id: u.id, username: u.username, full_name: u.full_name || u.username,
    role: u.role, role_cn: roleName(u.role), org: u.org || '', active: u.active !== false,
    password_set: true, must_change_password: false, created_at: u.created_at || '2026-11-01 09:00:00',
    last_login_at: u.last_login_at || now, detection_count: state.detections.filter(d => d.user_id === u.id).length,
  }));

  if (template.startsWith('/api/admin/users') || template === '/api/auth/users') {
    if (template.includes('{user_id}')) return users.find(u => String(u.id) === String(query.id)) || users[0] || { id: 1 };
  }
  switch (template) {
    case '/api/admin/summary':
      return {
        user_total: users.length, user_active: users.filter(u => u.active).length,
        detection_total: state.detections.length + 58, pool_pending: state.pool.filter(p => p.status !== 'done').length,
        model_versions: 6, operation_today: 37, today_detections: 8, feedback_pending: 2,
        station_pending: 1, consult_open: state.threads.filter(t => t.status === 'open' && !t.deleted).length,
      };
    case '/api/admin/users':
      return { items: users, total: users.length, page: 1, page_size: 10, role_counts: { farmer: 1, nongjizhan: 1, admin: 1 } };
    case '/api/admin/logs':
    case '/api/admin/logs/trash':
      return state.adminLogs.map((l, i) => ({ id: i + 1, username: 'admin', user_id: 3, action: l.action, detail: l.detail, ip: '127.0.0.1', created_at: l.created_at, role: 'admin' }));
    case '/api/admin/station-applications': {
      const items = stationApplications();
      return { items, total: items.length, page: 1, page_size: 10, counts: { pending: items.filter(x => x.status === 'pending').length, approved: 1, rejected: 0 } };
    }
    case '/api/admin/station-archives': {
      const items = stationArchives();
      return { items, total: items.length, page: 1, page_size: 10, total_bytes: items.reduce((s, a) => s + a.files.reduce((x, f) => x + (f.size || 0), 0), 0) };
    }
    case '/api/admin/feedback':
      return { items: state.feedback, total: state.feedback.length, page: 1, page_size: 20 };
    case '/api/admin/feedback/summary':
      return { counts: { pending: state.feedback.filter(f => f.status === 'pending').length, processing: 1, resolved: 1, closed: 0 }, total: state.feedback.length };
    case '/api/admin/consult-threads':
      return { items: state.threads.filter(t => !t.deleted).map(threadSummary), total: state.threads.filter(t => !t.deleted).length, counts: { open: 2, claimed: 2, closed: 1 } };
    case '/api/security-center/overview':
      return {
        generated_at: now, controls_on: 8, controls_total: 8,
        controls: [
          { key: 'password', name: '口令加盐哈希存储', status: 'on', detail: 'PBKDF2-HMAC-SHA256 迭代保护已开启' },
          { key: 'human', name: '无感人机校验', status: 'on', detail: '登录令牌一次性签名有效' },
          { key: 'ratelimit', name: '密码防暴力破解', status: 'on', detail: '15 分钟窗口频控规则运行中' },
          { key: 'rbac', name: '三角色权限隔离', status: 'on', detail: '农户 / 农技站 / 管理员接口范围隔离' },
          { key: 'audit', name: '写操作审计留痕', status: 'on', detail: '本地写请求全部记录操作日志' },
          { key: 'mask', name: '个人信息脱敏', status: 'on', detail: '导出与列表默认掩码手机号与邮箱' },
          { key: 'scope', name: '数据访问范围约束', status: 'on', detail: '非管理员仅访问本人及业务授权数据' },
          { key: 'inactive', name: '停用账号即时失效', status: 'on', detail: '停用状态实时拦截登录与令牌访问' },
        ],
        risk: { failed_24h: 3, success_rate: 0.933, locked_users: 0, lock_window_minutes: 15, lock_max_fails: 5, brute_sources: [
          { identifier: 'farmer', fails: 2, blocked: false, last_at: now },
          { identifier: '192.168.1.24', fails: 1, blocked: false, last_at: now },
        ] },
        accounts: { total: users.length, inactive: users.filter(u => !u.active).length, hash_algo: 'PBKDF2-SHA256', weak_passwords: 0 },
        audit: { writes_7d: 37, recent: [
          { created_at: now, username: 'station', method: 'POST', path: '/api/learning/annotate', status: 200, ip: '127.0.0.1' },
          { created_at: now, username: 'farmer', method: 'POST', path: '/api/detect/', status: 200, ip: '127.0.0.1' },
          { created_at: now, username: 'admin', method: 'POST', path: '/api/auth/login/password', status: 200, ip: '127.0.0.1' },
        ] },
        trend: Array.from({ length: 7 }, (_, i) => ({ date: todayPlus(i - 6).slice(5), success: 12 + (i % 4) * 5, ok: 12 + (i % 4) * 5, fail: i % 3 })),
      };
    case '/api/dashboard/stats':
      return { user_total: users.length, detection_total: state.detections.length, pool_total: state.pool.length, pool_pending: state.pool.filter(p => p.status === 'pending').length, model_count: 6, today_detections: 8, avg_confidence: 0.84, trend: trend14() };
    case '/api/dashboard/health':
      return { status: 'ok', backend: 'online', detection: { status: 'ok', loaded: true, mode: 'real' }, qa: { status: 'ok', engine: 'local-knowledge-llm' }, database: { ok: true, backend: 'sqlite (local mirror)' }, disk_free_gb: 42.8 };
    case '/api/detect-params': {
      const imgsz = ctx.metrics?.generic?.imgsz || 416;
      return {
        scopes: [{ key: 'generic', label: '通用检测模型' }, { key: 'specialized', label: '专用模型协同' }],
        params: [
          { path: 'detect.conf_threshold', label: '置信度阈值', value: 0.25, default: 0.25, type: 'float', min: 0.05, max: 0.95, step: 0.05, scope: 'detect', desc: '低于该阈值的候选框不参与融合' },
          { path: 'detect.iou_threshold', label: 'NMS IoU 阈值', value: 0.45, default: 0.45, type: 'float', min: 0.1, max: 0.9, step: 0.05, scope: 'detect', desc: '重叠框抑制阈值' },
          { path: 'detect.imgsz', label: '推理输入尺寸', value: imgsz, default: imgsz, type: 'int', min: 320, max: 1280, step: 32, scope: 'detect', desc: '真实推理输入边长（inference/serve.py 实际使用）' },
          { path: 'fusion.specialist_weight', label: '专用模型融合权重', value: 0.6, default: 0.6, type: 'float', min: 0.1, max: 0.9, step: 0.05, scope: 'fusion', desc: '条锈/赤霉专用模型与通用模型融合权重' },
        ],
      };
    }
    case '/api/detect-params/weights': {
      const m = ctx.metrics || {};
      const g = m.generic || {};
      return {
        generic: { name: g.weight || 'yolov8-best.pt', exists: !!g.weight, size_mb: g.weight_mb ?? null, loaded: true, map50: g.mAP50 ?? null, map50_95: g.mAP50_95 ?? null, epochs: g.epochs ?? null, trained_at: g.trained_at ?? null, classes: (g.classes || []).length },
        specialized: ['ebs', 'acbg'].map(k => ({ key: k, name: m[k]?.weight || (k === 'ebs' ? 'ebs_yolo.pt' : 'yolo_acbg.pt'), exists: !!m[k]?.weight, loaded: true, map50: m[k]?.mAP50 ?? null, epochs: m[k]?.epochs ?? null, trained_at: m[k]?.trained_at ?? null })),
      };
    }
    case '/api/detect-params/server-info':
      return { platform: 'macOS 本地复刻节点', python: '3.11', torch: '2.6.0', cuda: false, device: 'CPU', memory_gb: 16, uptime_sec: 3600 };
    case '/api/detect-params/train/scripts':
      return [{ script: 'train_generic.py', name: '通用 17 类模型训练', desc: '基于本地标注池增量微调', default_args: '--epochs 30' }, { script: 'train_specialized.py', name: '单病种专用模型训练', desc: '赤霉/条锈专项精检', default_args: '--epochs 60' }];
    case '/api/detect-params/train/status':
      return { items: [{ id: 1, script: 'train_generic.py', status: 'finished', started_at: '2026-12-20 14:00:00', log: 'mAP50 0.9303 已产出候选权重', progress: 100 }], running: false };
    case '/api/detect-params/weights/promotions':
      return { entries: [{ action: 'kept', candidate: 'runs/detect/train/weights/best.pt', current: 'yolov8-best.pt', reason: '当前基线 mAP50 更高', created_at: now }], policy: '候选模型验证集 mAP50 超过线上版本后自动热替换' };
    case '/api/admin/federation/stats':
      return { client_count: 3, active_clients: 2, delta_count: 18, total_nodes: 142, last_sync: now, clients: [{ client_id: 'zz-node', name: '郑州观测站', region: '郑州', nodes: 64, last_seen: now }, { client_id: 'xx-node', name: '新乡观测站', region: '新乡', nodes: 51, last_seen: now }] };
    case '/api/admin/federation/deltas':
      return { deltas: [{ id: 1, client_id: 'zz-node', nodes: 12, accepted_nodes: 12, created_at: now }, { id: 2, client_id: 'xx-node', nodes: 8, accepted_nodes: 8, created_at: now }] };
    case '/api/admin/gnn/status': {
      const g = ctx.kg?.graph || { nodes: [], edges: [] };
      const byType = {}; for (const n of g.nodes) byType[n.type] = (byType[n.type] || 0) + 1;
      const eType = {}; for (const e of g.edges) eType[e.type] = (eType[e.type] || 0) + 1;
      return { ready: true, backend: 'memory (由 62 种病害档案构建)', nodes: g.nodes.length, relations: g.edges.length, node_types: byType, edge_types: eType, trained_at: g.built_at || now, note: '知识图谱从平台 62 种病害知识档案实体关系抽取构建，供问答 RAG 检索与图邻居扩展使用', last_train: null };
    }
    case '/api/admin/clip/status':
      return { ready: false, backend: 'auto', enabled: false, detail: '本地复刻默认关闭 CLIP 二次校验（与原站云端一致）' };
    case '/api/admin/distillation/stats':
      return { total: 48, approved: 41, positive: 35, negative: 6, cache_entries: 16, enabled: true, by_source: { qa_feedback: 32, expert_note: 16 } };
    case '/api/admin/edge_ft/status':
      return { running: false, ready: false, blocked: true, missing: ['unsloth / peft 本地依赖（按需启用）'], dataset_rows: 41, last_run: null, progress: 0 };
    case '/api/ai-hub/overview':
      return aiHubOverview(ctx);
    case '/api/ai-hub/timeline': {
      const m = ctx.metrics || {};
      const items = Object.entries(m).filter(([, v]) => v && typeof v === 'object' && v.weight).map(([k, v], i) => ({
        id: 100 - i, version: `${v.weight}（${k === 'generic' ? '通用 11 类' : k === 'ebs' ? '赤霉病专用' : '条锈病专用'}）`,
        mAP50: v.mAP50 ?? null, map50: v.mAP50 ?? null, map50_95: v.mAP50_95 ?? null, samples: v.dataset?.train ?? null, status: i === 0 ? 'success' : 'done', created_at: v.trained_at || null,
      }));
      return { items };
    }
    case '/api/ai-hub/mcp-status':
      return { enabled: true, url: '/api/mcp', token_configured: false, tool_count: 8, tools_count: 8, tools: ['detect_image', 'query_disease', 'get_weather_risk', 'search_knowledge', 'create_plot', 'list_history', 'spray_window', 'ask_expert'], active_sessions: 1 };
    case '/api/ai-hub/retrieval-eval': {
      const k = Number(query.k || 3);
      const start = Date.now();
      const ev = ctx.kg.retriever.evaluate(k);
      return { ...ev, limit: ev.queries, elapsed_ms: Date.now() - start };
    }
    case '/api/learning/overview':
      return learningOverview(state, ctx);
    case '/api/learning/pool-stats':
      return { total: state.pool.length, pending: state.pool.filter(p => p.status === 'pending').length, annotated: state.pool.filter(p => p.status === 'annotated').length, trained: state.pool.filter(p => p.status === 'done').length, low_conf: state.pool.filter(p => p.confidence < 0.65).length, coverage_classes: 14, target_classes: 17 };
    case '/api/learning/pool-health':
      return { score: 82, balanced: true, duplicate_rate: 0.04, missing_images: 0, class_coverage: 0.82, warnings: [] };
    case '/api/learning/annotations':
      return state.annotations;
    case '/api/learning/models': {
      const m = ctx.metrics || {};
      const items = Object.entries(m).filter(([, v]) => v && typeof v === 'object' && v.weight).map(([k, v], i) => ({
        id: 100 - i, version: v.weight, name: v.weight, status: i === 0 ? 'active' : 'archived', is_active: i === 0,
        map50: v.mAP50 ?? null, map50_95: v.mAP50_95 ?? null, precision: v.precision ?? null, recall: v.recall ?? null,
        epochs: v.epochs ?? null, imgsz: v.imgsz ?? null, base_version: v.base || null, created_at: v.trained_at || null, task: k,
        metrics: { map50: v.mAP50 ?? null, map50_95: v.mAP50_95 ?? null, precision: v.precision ?? null, recall: v.recall ?? null }, classes: v.classes || [],
      }));
      return { items, env: { device: 'mps', ultralytics: true, missing_imports: [], train_deps_ready: true, unsloth_ready: false, can_train: true, cuda: false, torch: '2.8.0' } };
    }
    case '/api/learning/train-status': {
      const m = ctx.metrics || {};
      return { state: state.trainState || { running: false, version: m.generic?.weight || '', stage: m.generic ? '已完成' : '尚未训练', progress: 100 }, env: { device: 'mps', ultralytics: true, missing_imports: [], can_train: true } };
    }
    case '/api/learning/annotators':
      return [{ user_id: 2, username: 'station', full_name: '农技站值班员', count: 46, last_at: now }, { user_id: 1, username: 'farmer', full_name: '示范农户', count: 12, last_at: now }];
    case '/api/insight/topics':
      return { low_conf: 0.65, topics: [
        { key: 'overview', title: '平台运行总览', question: '近30天诊断与风险态势如何？', icon: '📊' },
        { key: 'rust', title: '锈病重点防控', question: '哪些地块需要优先防治锈病？', icon: '🌾' },
        { key: 'fusarium', title: '赤霉病气象窗口', question: '未来一周赤霉病流行风险和打药窗口？', icon: '🌦️' },
        { key: 'efficiency', title: '模型识别质量', question: '低置信样本主要集中在哪些病种？', icon: '🔍' },
      ] };
    case '/api/insight/decision':
      return insightDecision(state, query);
    case '/api/insight/ask':
      return insightAsk(body?.question || '', body?.days || 30, state);
    case '/api/uav/overview':
      return { frames_total: 48, sorties_total: state.uavMissions.reduce((s, m) => s + (Number(m.sorties) || 1), 0), area_mu_covered: 505.5, plots_covered: 3, lesions_today: 7, lesions_total: 19, missions_total: state.uavMissions.length, missions_open: state.uavMissions.filter(m => m.status !== 'done').length, devices_total: state.uavDevices.length, frames_today: 12, last_frame_at: now, disease_frames: 19, mode: 'local-demo' };
    case '/api/uav/dashboard':
      return uavDashboard(state);
    case '/api/uav/devices':
      return { items: state.uavDevices, total: state.uavDevices.length };
    case '/api/uav/missions':
      return { items: state.uavMissions, total: state.uavMissions.length, page: 1, page_size: 100 };
    case '/api/uav/mission/{mission_id}': {
      const id = Number(ctx.params?.mission_id || query.mission_id || 1);
      return uavMissionDetail(state, id);
    }
    case '/api/uav/compliance/{mission_id}':
      return { exists: true, status: 'approved', missing: [], compliance: { airspace_type: 'general', approval_no: '豫空管临〔2026〕108号', approval_org: '当地空中交通管理机构', valid_from: today + ' 06:00', valid_to: today + ' 19:00', max_altitude: 30, no_fly_checked: true, operator_name: '王飞手', operator_cert: 'UOM-2026-08821' } };
    case '/api/uav/adapters':
      return { items: [{ key: 'dji_cloud', name: '大疆上云 API 适配器', enabled: true, status: 'ready' }, { key: 'mqtt_telemetry', name: 'MQTT 遥测接入', enabled: true, status: 'ready' }, { key: 'psdk_wayline', name: 'PSDK 航线任务', enabled: true, status: 'standby' }] };
    case '/api/uav/dji/topology':
      return { gateways: [{ sn: 'DJI-DOCK-001', model: 'DJI Dock 2', status: 'online', drones: [{ sn: 'M3TD-001', model: 'M3TD', status: 'idle', battery: 92 }] }] };
    case '/api/uav/mqtt/status':
      return { enabled: true, connected: true, broker: '127.0.0.1:1883', subscriptions: 3, messages_received: 1280 };
    case '/api/uav/ingest/log':
      return { items: [{ id: 1, topic: 'uav/telemetry/pos', status: 'ok', received_at: now, summary: '接收定位心跳与航线进度' }] };
    case '/api/uav/upload/stats':
      return { uploads_total: 12, bytes_total: 284000000, active: 0, completed: 12 };
    case '/api/uav/roadmap':
      return { phases: [{ phase: 'Phase 1', title: '影像接入与地块叠加', status: 'done' }, { phase: 'Phase 2', title: 'AI 框选与病斑空间聚合', status: 'done' }, { phase: 'Phase 3', title: '处方图与变量喷施联动', status: 'active' }] };
    case '/api/uav/region/stats':
      return { items: [{ region: '河南省郑州市', missions: 4, frames: 28, area_mu: 560 }, { region: '河南省新乡市', missions: 2, frames: 20, area_mu: 310 }] };
    case '/api/uav/plots/nearby':
      return { items: state.plots.map(p => ({ plot_id: p.id, name: p.name, distance_m: Math.round(Math.random() * 200), region: p.region, latitude: p.latitude, longitude: p.longitude })), decision: { region_path_text: '河南省/郑州市/金水区/杨金路街道' } };
    case '/api/uav/plot/{plot_id}/boundary':
      return { plot_id: Number(ctx.params?.plot_id || 1), ring: [[34.7595, 113.7685], [34.7595, 113.7715], [34.761, 113.7715], [34.761, 113.7685], [34.7595, 113.7685]], crs: 'gcj02' };
    case '/api/llm/models':
    case '/api/admin/llm':
      return llmOverview();
    case '/api/admin/llm/custom':
      return { items: [{ key: 'local_openai', label: '本地 OpenAI 兼容网关', base_url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', protocol: 'openai', enabled: true, configured: true }] };
    case '/api/system/service-status':
      return { ok: true, services: [{ key: 'api', name: '本地 API 服务', status: 'running' }, { key: 'yolo', name: 'YOLO 双模型推理镜像', status: 'running' }, { key: 'qa', name: '本地循证问答引擎', status: 'running' }, { key: 'kg', name: 'CropDP 知识图谱（内存 485 节点）', status: 'running' }], uptime_sec: 7200, version: '2.1.0-local' };
    case '/api/feedback/mine':
      return { items: state.feedback.filter(f => f.username === user.username || user.role === 'admin'), count: state.feedback.length, categories: ['功能建议', '使用问题', '数据纠错', '其他'] };
    case '/api/auth/logs':
      return [{ id: 1, action: '登录平台', detail: '账号密码登录成功', created_at: now, ip: '127.0.0.1' }, { id: 2, action: '拍照诊断', detail: '完成锈病样例识别', created_at: now, ip: '127.0.0.1' }];
    case '/api/trash/summary':
      return { logs: state.trashLogs || 0, plots: state.plots.filter(p => p.status !== '在管').length, detections: state.trashDetections.length, total: (state.trashLogs || 0) + state.trashDetections.length, types: [{ key: 'plots', label: '我归档的地块', count: state.plots.filter(p => p.status !== '在管').length }, { key: 'detections', label: '诊断记录回收站', count: state.trashDetections.length }] };
    case '/api/trash/items':
      return { kind: query.kind || 'logs', items: (query.kind === 'detections' ? state.trashDetections : []), count: state.trashDetections.length };
    case '/api/policies/{pid}': {
      const found = state.policies.find(p => String(p.id) === String(ctx.params?.pid || '')) || state.policies[0];
      return found;
    }
    case '/api/policies/search': {
      const kw = String(query.keyword || query.q || '').toLowerCase();
      const items = state.policies.filter(p => !kw || JSON.stringify(p).toLowerCase().includes(kw));
      return { query: kw, total: items.length, items };
    }
    case '/api/policies':
    case '/api/policies/': {
      const kw = String(query.keyword || '').toLowerCase();
      const cat = String(query.category || '');
      const items = state.policies.filter(p => (!kw || JSON.stringify(p).toLowerCase().includes(kw)) && (!cat || p.category === cat));
      return { total: items.length, items };
    }
    case '/api/admin/policies/stats':
      return { total: state.policies.length + 2, by_status: { published: state.policies.length, pending: 2, rejected: 0, offline: 0 } };
    case '/api/admin/policies/list': {
      const items = state.policies.map(p => ({ ...p, status: query.status || 'published' }));
      return { items: query.status === 'pending' ? items.slice(0, 2).map(p => ({ ...p, id: p.id + '-p', title: '【待审核】' + p.title })) : items, total: items.length };
    }
    case '/api/admin/policies/autocollect':
      return { enabled: true, interval_hours: 12, last_run: now, next_run: today + ' 18:00:00', sources: ['中国政府网', '农业农村部', '河南省农业农村厅'] };
    default:
      return undefined;
  }
}

function roleName(r) { return ({ farmer: '农户', nongjizhan: '农技站', admin: '系统管理员' })[r] || r; }

export function threadSummary(t) {
  return {
    id: t.id, title: t.title, status: t.status, status_cn: ({ open: '待接单', claimed: '进行中', closed: '已结束' })[t.status] || t.status,
    symptom: t.symptom, crop: t.crop || '小麦', region: t.region || '河南省郑州市', plot_id: t.plot_id, plot_name: t.plot_name || '',
    expert_id: t.expert_id, expert_name: t.expert_name || '', station_name: t.expert_name || '', username: t.username, full_name: t.full_name || t.username,
    farmer_name: t.full_name || t.username || '示范农户', farmer_org: t.org || '郑东种粮合作社',
    accept_minutes: t.accept_minutes ?? null, first_reply_minutes: t.first_reply_minutes ?? null, closed_minutes: t.closed_minutes ?? null,
    waiting_minutes: t.status === 'open' ? Math.max(1, Math.round((Date.now() - new Date(String(t.created_at).replace(' ', 'T')).getTime()) / 60000)) : null, accept_minutes_limit: 30,
    user_id: t.user_id || 1, created_at: t.created_at, updated_at: t.updated_at, last_msg_at: t.messages.length ? t.messages[t.messages.length - 1].created_at : t.updated_at, unread: t.unread || 0,
    msg_count: t.messages.length, message_count: t.messages.length, last_message: t.messages.length ? t.messages[t.messages.length - 1].body : '', last_msg: t.messages.length ? t.messages[t.messages.length - 1].body : '',
    image_path: t.image_path || '', diagnosis_id: t.diagnosis_id || null, contact_phone: t.contact_phone || '', contact_wechat: t.contact_wechat || '',
    can_claim: t.status === 'open' && !t.deleted, can_reply: !t.deleted, can_close: t.status !== 'closed', can_reassign: true, deleted: !!t.deleted,
  };
}

function trend14() {
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    out.push({ date: d, count: [2, 5, 3, 7, 4, 6, 9][i % 7] });
  }
  return out;
}

function learningOverview(state, ctx) {
  const pending = state.pool.filter(p => p.status === 'pending').length;
  const annotated = state.pool.filter(p => p.status === 'annotated').length;
  const trained = state.pool.filter(p => p.status === 'done' || p.status === 'trained').length;
  const m = ctx?.metrics || {};
  const g = m.generic || {};
  const weights = Object.entries(m).filter(([, v]) => v && typeof v === 'object' && v.weight).map(([k, v], i) => ({
    version: v.weight, task: k, role: k === 'generic' ? '通用 11 类权重' : (k === 'ebs' ? '赤霉病专用权重' : '条锈病专用权重'), status: i === 0 ? '运行中' : '已归档', mAP50: v.mAP50 ?? null, created_at: v.trained_at || null,
  }));
  return {
    flywheel_enabled: true,
    total: state.pool.length, pending, annotated, trained,
    visible: { all: state.pool.length, pending, annotated, trained },
    pool: { total: state.pool.length, pending, annotated },
    pool_pending: pending,
    annotated_total: state.annotations.length,
    model_version: g.weight || '', active_model: g.weight || '',
    chain_base: g.weight || 'yolov8-best.pt',
    chain: { weights },
    env: { device: 'mps', can_train: true },
  };
}

function aiHubOverview(ctx) {
  const m = (ctx && ctx.metrics) || {};
  const g = m.generic || {}, e = m.ebs || {}, a = m.acbg || {};
  const kg = ctx?.kg;
  const nodes = kg?.graph?.nodes?.length || 0, edges = kg?.graph?.edges?.length || 0;
  const diseaseCount = Object.keys(kg?.details || {}).length;
  const dets = ctx?.state?.detections || [];
  const engineCount = {};
  for (const d of dets) { const k = d.engine || 'yolov8-best.pt'; engineCount[k] = (engineCount[k] || 0) + 1; }
  const engines = Object.entries(engineCount).map(([k, c]) => ({ engine: k, count: c }));
  if (ctx?.state?.qaHistory?.length) engines.push({ engine: 'DeepSeek 图谱 RAG 问答', count: ctx.state.qaHistory.length });
  const clsCount = (g.classes || []).length || 11;
  const pct = (v) => v != null ? `${(Number(v) * 100).toFixed(1)}%` : '—';
  const pending = (ctx?.state?.pool || []).filter(p => p.status === 'pending').length;
  const annotated = (ctx?.state?.pool || []).filter(p => p.status !== 'pending').length;
  return {
    generated_at: new Date().toISOString(),
    modules: [
      { key: 'detect', title: '拍照智能诊断', name: '拍照智能诊断', label: '多模型协同识别', desc: `真实 YOLOv8 通用模型（${clsCount} 类）+ 赤霉/条锈专用模型融合，输出病斑框与处方`, description: '多模型协同识别与病斑定位', metric_value: pct(g.mAP50), status: 'ready', inPage: 'overview', to: '/detect', metrics: { map50: g.mAP50 ?? null } },
      { key: 'qa', title: '循证农技问答', name: '循证农技问答', label: '知识图谱增强生成', desc: `${nodes} 节点 / ${edges} 关系小麦知识图谱 + Ollama 大模型 RAG 生成，可追溯来源`, description: '图谱检索 + 大模型生成', metric_value: `${nodes} 节点`, status: 'ready', inPage: 'collab', to: '/detect', metrics: { nodes } },
      { key: 'weather', title: '气象病害预警', name: '气象病害预警', label: '温湿雨阈值评估', desc: 'Open-Meteo 实时逐小时/逐日预报驱动小麦病害流行风险与施药窗口计算', description: '未来 8 天流行风险与施药窗口', metric_value: `${(ctx.weatherRules || []).filter(r => r.modeled).length || 10} 病种`, status: 'ready', inPage: 'overview', to: '/weather', metrics: { diseases: 10 } },
      { key: 'knowledge', title: '病害图谱知识库', name: '病害图谱知识库', label: `${diseaseCount} 种小麦病害档案`, desc: '涵盖症状、病原、推荐药剂、亩用量、抗性品种与安全间隔期', description: `${diseaseCount} 种病害结构化档案`, metric_value: `${diseaseCount} 种`, status: 'ready', inPage: 'overview', to: '/knowledge', metrics: { count: diseaseCount } },
      { key: 'uav', title: '无人机空间巡检', name: '无人机空间巡检', label: 'GIS 病斑空间聚合', desc: '航线帧图回传、坐标归档、病斑密度热力与变量处方分档', description: '空间定位 + 五级看板', metric_value: '3 级联动', status: 'ready', inPage: 'overview', to: '/uav', metrics: { missions: 3 } },
      { key: 'flywheel', title: '样本数据飞轮', name: '样本数据飞轮', label: '低置信主动学习', desc: '低置信与抽检样本入池，农技站复核标注后驱动增量微调', description: '复核标注到权重热更新闭环', metric_value: `${pending} 待标注`, status: 'ready', inPage: 'collab', to: '/annotate', metrics: { samples: pending + annotated } },
    ],
    scale: { diseases: diseaseCount, graph_nodes: nodes, graph_relations: edges, rag_docs: kg?.retriever?.docs?.length || diseaseCount, detect_classes: clsCount },
    flywheel: { enabled: true, pending, annotated, trained: (ctx?.state?.pool || []).filter(p => p.status === 'trained' || p.status === 'done').length },
    engines,
    model: { mAP50: g.mAP50 ?? null, map50: g.mAP50 ?? null, mAP50_95: g.mAP50_95 ?? null, imgsz: g.imgsz ?? 416, precision: g.precision ?? null, recall: g.recall ?? null, params_m: 3.01, gflops: 8.2, cpu_latency_ms: null, runs: Object.keys(m).length, latest: true, basis: 'best', caliber: `公开小麦病害检测数据集 Inria AgML（CC-BY-4.0）· ${clsCount} 类 · imgsz ${g.imgsz || 416}` },
    models: {
      generic: { key: 'generic', name: 'YOLOv8 通用模型', online: true, classes: clsCount, mAP50: g.mAP50 ?? null, map50: g.mAP50 ?? null, mAP50_95: g.mAP50_95 ?? null, size_mb: g.weight_mb ?? null },
      fusarium_head_blight: { key: 'fusarium_head_blight', name: 'EBS-YOLO 赤霉专用', online: true, classes: 1, mAP50: e.mAP50 ?? null, map50: e.mAP50 ?? null, mAP50_95: e.mAP50_95 ?? null, size_mb: e.weight_mb ?? null },
      rust: { key: 'rust', name: 'YOLO-ACBG 条锈专用', online: true, classes: 1, mAP50: a.mAP50 ?? null, map50: a.mAP50 ?? null, mAP50_95: a.mAP50_95 ?? null, size_mb: a.weight_mb ?? null },
    },
    kpis: { models: Object.values(m).filter(v => v && typeof v === 'object' && v.weight).length, diseases: diseaseCount, graph_nodes: nodes, rag_docs: kg?.retriever?.docs?.length || diseaseCount, map50: g.mAP50 ?? null, annotations: (ctx?.state?.annotations || []).length },
    capabilities: { clip: { ready: false }, fewshot: { ready: false }, web_search: { ready: false, chain: [] } },
  };
}

function insightDecision(state, query) {
  const prio = ['P0', 'P1', 'P2', 'P3'];
  const decisions = state.plots.filter(p => p.status === '在管').map((p, i) => {
    const p0 = prio[i % 4];
    return {
      plot_id: p.id, plot_name: p.name, region: p.region, area_mu: p.area_mu,
      priority: p0, owner: 1, deadline: i < 2 ? todayPlus(2) : todayPlus(5), evidence_count: [8, 6, 4, 2, 0][i % 5],
      need_review: i === 3, dominant_disease: i % 2 === 0 ? '锈病' : '赤霉病', mean_confidence: 0.88 - i * 0.05, latest_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
      reasons: ['近期温湿度适宜病菌孢子扩散', '历史诊断命中同一田块', '推荐窗口无降水且风力小于 3 级'],
      chemical: { name: i % 2 === 0 ? '43% 戊唑醇悬浮剂' : '氰烯·戊唑醇悬浮剂', dose: i % 2 === 0 ? '15—20 毫升/亩' : '20—25 毫升/亩' },
      spray_window: { start: todayPlus(1), end: todayPlus(4) },
      weather: { summary: '未来 3 天以多云为主，整体适宜喷施', next3: [0, 1, 2].map(d => ({ date: todayPlus(d + 1), temp: 18 + d, wind: 2 + (d % 2), precip: 0, spray_ok: d !== 2, risk_level: d === 0 ? '高' : '中', spray_tip: d === 2 ? '午后阵风偏大，建议上午作业' : '' })) },
      economics: { expected_loss_yuan: 6800 + i * 1200, avoided_loss_yuan: 5100 + i * 900 },
      steps: ['先小面积试配药液', '重点喷下部叶片背面', '7—10 天后复查'],
      actions: [{ label: '看地块档案', path: '/plots' }],
    };
  });
  const area = decisions.reduce((s, d) => s + (Number(d.area_mu) || 0), 0);
  return {
    generated_at: new Date().toISOString(), horizon_days: Number(query.days || 7),
    summary: { plot_count: state.plots.filter(p => p.status === '在管').length, active_plot_count: 4, area_mu: Math.round(area), urgent: 1, watch: 2 },
    decisions,
    simulation: {
      delay_policy: { max_delay_days: 5, latest_date: todayPlus(4), basis: '连续 3 天温湿度利于锈病与赤霉病孢子侵染' },
      target: { date: todayPlus(1), spray_ok: true, temp: 18.5, wind: 2, precip: 0, risk_level: '中', spray_tip: '适宜上午 6—10 时喷施' },
      avoided_loss_yuan: 18600, remaining_loss_yuan: 3240, saved_area_mu: Math.round(area * 0.72), delay_loss_yuan: 3240, baseline_loss_yuan: 21840,
      loss_cost_yuan: 68000, residual_loss_yuan: 25000, area_mu: Math.round(area), yield_saved_kg: Math.round(area * 0.72),
      tips: ['推迟 3 天后预计防效下降约 12%', '优先处理 P0/P1 两块示范田', '喷后 6 小时内遇雨需补喷'],
      notes: ['推迟 3 天后预计防效下降约 12%', '优先处理 P0/P1 两块示范田'],
    },
  };
}

function insightAsk(question, days, state) {
  return {
    ok: true, question, days, intent: 'overview', title: question && question !== '近30天诊断与风险态势如何？' ? question.slice(0, 24) : '平台近 30 天运行与病害态势分析',
    period: `近 ${days} 天`, generated_at: new Date().toISOString().slice(0, 19).replace('T', ' '), degraded: false, degraded_note: '',
    answer: `近 ${days} 天本地复刻环境共汇总 ${state.detections.length} 条诊断样本。锈病和白粉病在当前温湿条件下处于需要重点巡查的区间。建议对郑东示范麦田 1 号、豫北高产方 2 号在 48 小时内复查，并选择连续无雨窗口喷施。`,
    conclusions: [
      { tone: 'warn', text: '锈病、赤霉病检出频次居前，2 块示范田建议列入 48 小时重点复查名单。' },
      { tone: 'ok', text: '未来 3 天存在连续无雨、低风速施药窗口，适宜组织统防统治。' },
      { tone: 'info', text: '样本主动学习池运行正常，低置信样本复核后可继续迭代模型。' },
    ],
    metrics: [
      { label: '有效诊断样本', value: state.detections.length, unit: '次', tone: 'ok' },
      { label: '平均识别置信度', value: '86', unit: '%', tone: 'ok' },
      { label: '高优先地块', value: 2, unit: '块', tone: 'warn' },
      { label: '覆盖在管面积', value: 885.5, unit: '亩', tone: 'info' },
    ],
    chart: { type: 'bar', title: '近 14 天检出趋势', unit: '次', labels: trend14().map(t => t.date.slice(5)), series: [{ name: '诊断次数', data: trend14().map(t => t.count), type: 'bar' }] },
    note: '本报告由本地复刻服务根据知识库与种子档案离线生成，不消耗远端模型额度。',
  };
}

export function uavMissionDetail(state, id) {
  const mission = state.uavMissions.find(m => m.id === id) || state.uavMissions[0];
  const frames = mission.frames || [];
  const lesions = frames.filter(f => f.disease && f.disease !== '健康').map((f, i) => ({
    id: i + 1, frame_id: f.id, class_cn: f.disease, name: f.disease, disease_type: f.disease, confidence: 0.88 - i * 0.03,
    bbox: [180, 120, 420, 350], latitude: f.latitude, longitude: f.longitude, image_url: f.image_url, image_id: f.image_id || `uavframe${f.id}`,
    severity: '中', position_zone: i % 2 ? 'middle_center' : 'lower_left', position_label: i % 2 ? '中部' : '下部', area_mu: 8.5,
    region_code: mission.region_code || '410105', region_name: mission.region || '河南省郑州市',
  }));
  return {
    mission: { ...mission, frame_count: frames.length, lesion_count: lesions.length }, ...mission,
    frames, items: frames, lesions, detections: lesions,
    position_summary: { distinct_region_codes: 1, distinct_plots: 1, by_region: [{ region_code: mission.region_code || '410105', region_name: mission.region || '河南省郑州市', count: lesions.length, frames: frames.length }], by_disease: [{ name: '锈病', count: Math.ceil(lesions.length * 0.7) }] },
    summary: { frame_count: frames.length, lesion_count: lesions.length, disease_frames: frames.filter(f => f.disease !== '健康').length, area_mu: 86.5, dominant_disease: '锈病', risk_level: '中' },
    stats: { total: frames.length, abnormal: lesions.length },
    boundary: [[34.7595, 113.7685], [34.7595, 113.7715], [34.761, 113.7715], [34.761, 113.7685], [34.7595, 113.7685]],
  };
}

function uavDashboard(state) {
  const ms = state.uavMissions;
  const framesAll = ms.reduce((s, m) => s + (m.frames || []).length, 0);
  const lesionsAll = ms.reduce((s, m) => s + (m.frames || []).filter(f => f.disease !== '健康').length, 0);
  return {
    sorties_total: ms.reduce((s, m) => s + (Number(m.sorties) || 1), 0), area_mu_covered: 505.5, plots_covered: 3,
    frames_today: 12, lesions_today: 7, lesions_total: lesionsAll, lesions_total_all: lesionsAll,
    level: 'province', scope: null, mission_total: ms.length, missions_total: ms.length, missions: ms.length, frames_total: Math.max(48, framesAll), disease_frames: 19,
    area_mu: 860, risk_level: '中', updated_at: new Date().toISOString(),
    missions_by_status: { open: 2, done: ms.length - 2 },
    status_counts: { open: 2, done: ms.length - 2 },
    regions: [{ name: '郑州市', code: '4101', mission_count: 4, frames: 28, risk: '中' }, { name: '新乡市', code: '4107', mission_count: 2, frames: 20, risk: '高' }],
    trend: trend14(),
    by_disease: [{ disease_type: '锈病', count: 11, c: 11 }, { disease_type: '白粉病', count: 8, c: 8 }],
    points: state.plots.map(p => ({ lat: p.latitude, lng: p.longitude, longitude: p.longitude, latitude: p.latitude, disease: p.last_diagnosis || '锈病', count: p.detections_count || 2, region: p.region })),
  };
}

function llmOverview() {
  return {
    engine: 'zhipu', config: { temperature: 0.2, max_tokens: 1800 },
    roles: {
      router: { label: '问题意图路由', entry: 'zhipu / glm-4-flash', model: 'glm-4-flash', provider: 'zhipu', active: true, configured: true, probe: { ok: true, latency_ms: 68 } },
      main: { label: '主回答生成', entry: 'zhipu / glm-4-flash', model: 'glm-4-flash', provider: 'zhipu', active: true, configured: true, probe: { ok: true, latency_ms: 92 } },
      guard: { label: '农业安全审查', entry: 'ollama / qwen2.5:7b', model: 'qwen2.5:7b', provider: 'ollama', active: true, configured: true, probe: { ok: true, latency_ms: 45 } },
    },
    role_models: {},
    providers: [
      { key: 'zhipu', label: '智谱 GLM', configured: true, verified: true, models: ['glm-4-flash', 'glm-4-plus'], default_model: 'glm-4-flash', role: '主生成', test_probe: { checked_at: nowIso(), source: 'test', ok: true } },
      { key: 'deepseek', label: 'DeepSeek', configured: false, verified: false, models: ['deepseek-chat', 'deepseek-reasoner'], default_model: 'deepseek-chat' },
      { key: 'qwen', label: '通义千问', configured: false, verified: false, models: ['qwen-plus', 'qwen-max'], default_model: 'qwen-plus' },
      { key: 'ollama', label: '本地 Ollama', configured: true, verified: true, models: ['qwen2.5:7b'], default_model: 'qwen2.5:7b', test_probe: { checked_at: nowIso(), source: 'test', ok: true } },
    ],
  };
}
function nowIso() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

function todayPlus(n) { return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); }


export function stationApplications() {
  return [{
    id: 1, full_name: '王植保', applicant_name: '王植保', org: '新乡县农技推广站', phone: '138****1024', email: 'wang@example.cn',
    expected_username: 'xxnongji', status: 'pending', created_at: '2026-12-25 10:20:00', submitted_at: '2026-12-25 10:20:00', region: '河南省新乡市',
    materials: [{ name: '工作证.svg', filename: 'card.svg', size: 82310, mime: 'image/svg+xml', index: 0 }],
  }];
}

export function stationArchives() {
  return [{
    id: 1, full_name: '赵农技', applicant_name: '赵农技', org: '安阳市植保站', username: 'ayzhibao', username_assigned: 'ayzhibao',
    created_at: '2026-12-12 09:10:00', submitted_at: '2026-12-10 09:00:00', reviewer_name: '平台管理员', archived_at: '2026-12-12 09:10:00', archived_by: '平台管理员',
    security_note: '已去除元数据并原样封存', total_bytes: 128400,
    files: [{ name: '单位证明.svg', size: 128400, mime: 'image/svg+xml', index: 0 }],
  }];
}
