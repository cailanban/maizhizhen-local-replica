import fs from 'node:fs';
import path from 'node:path';

export function buildSeed(dataDir) {
  const fix = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, 'fixtures', name), 'utf8'));
  const diseases = fix('api__detect__diseases.json');
  const policyData = fix('api__policies.json');
  const sampleImgs = [
    '/static/demo_samples/sample_15_rust_leaf.jpg',
    '/static/demo_samples/sample_14_fusarium_field.jpg',
    '/static/demo_samples/sample_12_aphid_colony.jpg',
    '/static/demo_samples/sample_16_smut_ear.jpg',
    '/static/demo_samples/sample_0_healthy_crop.jpg',
  ];
  const diseaseNames = ['锈病', '赤霉病', '白粉病', '蚜虫', '纹枯病', '锈病', '赤霉病', '黑穗病', '白粉病', '锈病', '蚜虫', '叶枯病'];
  const regions = ['河南省郑州市郑东新区', '河南省新乡市原阳县', '河南省开封市尉氏县', '河南省周口市太康县', '河南省驻马店市遂平县'];
  const nowBase = Date.now();

  const plots = [
    { id: 1, name: '郑东示范麦田 1 号', code: 'ZD-001', region: regions[0], province: '河南省', city: '郑州市', county: '郑东新区', area_mu: 128.5, variety: '郑麦 136', last_diagnosis: '锈病' },
    { id: 2, name: '豫北高产方 2 号', code: 'YB-002', region: regions[1], province: '河南省', city: '新乡市', county: '原阳县', area_mu: 86.0, variety: '百农 4199', last_diagnosis: '赤霉病' },
    { id: 3, name: '尉氏农场东区', code: 'WS-003', region: regions[2], province: '河南省', city: '开封市', county: '尉氏县', area_mu: 210.0, variety: '周麦 27', last_diagnosis: '白粉病' },
    { id: 4, name: '太康示范合作社南田', code: 'TK-004', region: regions[3], province: '河南省', city: '周口市', county: '太康县', area_mu: 156.0, variety: '郑麦 369', last_diagnosis: '蚜虫' },
    { id: 5, name: '遂平高标准农田', code: 'SP-005', region: regions[4], province: '河南省', city: '驻马店市', county: '遂平县', area_mu: 305.0, variety: '西农 979', last_diagnosis: '' },
  ].map((p, i) => ({
    ...p, crop: '小麦', address: p.region + '高标准农田示范区', soil: '潮土', irrigation: '井灌配套',
    sowing_date: '2026-10-18', status: '在管', note: '本地复刻演示地块', latitude: 34.76 + i * 0.11, longitude: 113.77 - i * 0.23,
    coord_crs: 'gcj02', detections_count: [5, 4, 3, 2, 0][i], last_detected_at: new Date(nowBase - (i + 1) * 86400000).toISOString().slice(0, 19).replace('T', ' '),
    is_owner: true, owner_name: '示范农户', created_at: '2026-10-20 09:00:00', updated_at: new Date(nowBase - i * 3600000).toISOString().slice(0, 19).replace('T', ' '),
    province_code: '41', city_code: '4101', county_code: '410105', region_code: '410105',
  }));

  const detections = diseaseNames.map((dName, i) => {
    const d = diseases.find(x => x.name_cn === dName) || diseases[0];
    const img = dName === '健康' ? sampleImgs[4] : sampleImgs[diseaseNames.indexOf(dName) % 4] || sampleImgs[0];
    const conf = Number((0.94 - (i % 7) * 0.055).toFixed(4));
    const created = new Date(nowBase - i * 17.5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    return {
      id: 100 + i, image_id: 'localseed' + String(i + 1).padStart(4, '0'), image_path: img, image_url: img,
      disease_type: d.name_cn, confidence: conf, confidence_pct: Math.round(conf * 100),
      bbox: JSON.stringify([48 + (i % 3) * 20, 36, 260, 300]), bbox_norm: '[15, 10, 82, 88]',
      image_width: 640, image_height: 480, weather_temp: 18.4 + (i % 5), weather_humidity: 68 + (i % 4) * 5,
      engine: 'yolov8-best.pt', user_id: (i % 4 === 0 ? 2 : 1), username: i % 4 === 0 ? 'station' : 'farmer', user_role: i % 4 === 0 ? 'nongjizhan' : 'farmer',
      note: i === 0 ? '叶片正面散生橙褐色孢子堆，建议本周内复查施药窗口。' : (i % 3 === 0 ? '示范田例行巡查' : ''),
      plot_id: (i % 4) + 1, region: regions[i % 5], latitude: 34.75 + (i % 5) * 0.08, longitude: 113.62 + (i % 5) * 0.12,
      created_at: created, took_ms: 2600 + i * 110, stage_ms: { detect: 2100, rag: 400 }, can_delete: true,
      detections: [{ class_name: d.name_en, class_cn: d.name_cn, confidence: conf, confidence_basis: 'model', model: 'generic', bbox: [48, 36, 260, 300], bbox_norm: [15, 10, 82, 88], severity: d.severity, symptoms: d.symptoms, pathogen: '', recommend_chemical: d.recommend_chemical, method: d.farmer_summary, farmer_summary: d.farmer_summary, dosage: [], resistant_varieties: d.resistant_varieties, category: d.category }],
    };
  });

  const threads = [
    makeThread(1, '小麦下部叶片出现黄斑，是否需要马上打药？', 'claimed', '李植保', 2, 0.7, 0),
    makeThread(2, '麦穗局部发白干枯，担心赤霉病扩散', 'open', '', null, 0.3, 1),
    makeThread(3, '蚜虫集中在穗部，选哪种药对授粉影响小', 'claimed', '张农技', 4, 0.1, 0),
    makeThread(4, '播种后苗黄苗弱，可能是纹枯病吗', 'closed', '李植保', 2, 6, 2),
  ];

  const pool = detections.slice(0, 8).map((d, i) => ({
    id: 501 + i, log_id: d.id, image_id: d.image_id, image_url: d.image_url, image_path: d.image_path, image_missing: false,
    status: i < 5 ? 'pending' : 'annotated', disease_type: i < 5 ? '' : d.disease_type, confidence: 0.42 + (i % 4) * 0.06, uncertainty_score: 0.28 + (i % 4) * 0.09,
    detections: d.detections, username: d.username, user_role: d.user_role, created_at: d.created_at, region: d.region,
    source: i % 2 ? '低置信主动入池' : '随机抽检', model_version: 'v3.2.0', bbox: d.bbox,
  }));

  const policyFixItems = (policyData.items || []).map((p, i) => ({
    ...p, publish_date: `2026-0${(i % 9) + 1}-15`, effective_date: `2026-0${(i % 9) + 1}-20`, status: 'published', key_points: p.key_points?.length ? p.key_points : ['支持小麦病虫害统防统治与绿色防控', '重点防控区开展专业化应急作业补助'],
    full_text: p.full_text || `${p.summary || p.title}\n\n一、总体要求\n坚持预防为主、综合防治，强化监测预警与统防统治。\n\n二、支持措施\n对符合条件的种粮大户、农民合作社和植保服务组织给予作业补助。`,
  }));
  const extraPolicies = [
    { id: 'local-2026-01', title: '2026 年小麦重大病虫害防控技术方案', doc_no: '农技植保〔2026〕12号', level: '国家级', region: '全国', category: '防灾减灾', publish_date: '2026-02-18', effective_date: '2026-02-18', expiry_status: '现行有效', source_name: '全国农业技术推广服务中心', source_url: '', summary: '部署条锈病、赤霉病、蚜虫等重大病虫害监测防控与统防统治工作。', key_points: ['条锈病“发现一点、控制一片”', '赤霉病坚持预防为主、见花打药', '推进高效低风险药剂替代'], full_text: '坚持关口前移、预防为主。黄淮海麦区重点抓好赤霉病、条锈病、白粉病和蚜虫防控，严格执行农药安全使用规范。', status: 'published' },
    { id: 'local-2026-02', title: '河南省小麦“一喷三防”补助实施方案', doc_no: '豫农文〔2026〕56号', level: '省级', region: '河南省', category: '补贴', publish_date: '2026-03-10', effective_date: '2026-03-10', expiry_status: '现行有效', source_name: '河南省农业农村厅', source_url: '', summary: '支持在小麦穗期统一开展防病、防虫、防干热风作业。', key_points: ['重点支持专业化服务组织作业', '资金补贴与作业面积核验挂钩'], full_text: '各地要统筹资金用于小麦“一喷三防”药剂采购与作业补助，优先保障赤霉病常发重发区。', status: 'published' },
  ];

  return {
    version: 1,
    users: [
      { id: 1, username: 'farmer', password: '123456', role: 'farmer', full_name: '示范农户', org: '郑东种粮合作社', active: true, created_at: '2026-10-01 09:00:00' },
      { id: 2, username: 'station', password: '123456', role: 'nongjizhan', full_name: '农技站值班员', org: '河南省农技推广总站', active: true, created_at: '2026-10-01 09:00:00' },
      { id: 3, username: 'admin', password: '123456', role: 'admin', full_name: '平台管理员', org: '麦智诊运营中心', active: true, created_at: '2026-10-01 09:00:00' },
    ],
    plots, detections, trashDetections: [], pool, threads,
    annotations: [{ id: 1, pool_id: 506, image_url: sampleImgs[2], image_path: sampleImgs[2], disease_type: '白粉病', username: 'station', annotator: '农技站值班员', annotator_name: '农技站值班员', full_name: '农技站值班员', created_at: new Date(nowBase - 86400000).toISOString().slice(0, 19).replace('T', ' '), note: '病斑清晰，确认白粉病' }],
    models: [
      { id: 6, version: 'v3.2.0', name: 'v3.2.0', status: 'active', is_active: true, map50: 0.9303, map50_95: 0.7571, epochs: 30, base_version: 'v3.1.0', created_at: '2026-12-18 11:30:00', metrics: { map50: 0.9303, map50_95: 0.7571, precision: 0.8154, recall: 0.8936 } },
      { id: 5, version: 'v3.1.0', name: 'v3.1.0', status: 'archived', is_active: false, map50: 0.924, map50_95: 0.746, epochs: 30, base_version: 'v3.0.0', created_at: '2026-11-28 10:00:00', metrics: { map50: 0.924, map50_95: 0.746 } },
      { id: 4, version: 'v3.0.0', name: 'v3.0.0', status: 'archived', is_active: false, map50: 0.91, map50_95: 0.73, epochs: 50, created_at: '2026-11-02 08:00:00', metrics: { map50: 0.91, map50_95: 0.73 } },
    ],
    policies: [...extraPolicies, ...policyFixItems],
    feedback: [
      { id: 1, username: 'farmer', full_name: '示范农户', role: 'farmer', category: '功能建议', content: '希望历史记录能按地块筛选导出。', status: 'resolved', reply: '已上线地块筛选与 CSV 导出。', created_at: '2026-12-22 14:00:00', updated_at: '2026-12-23 09:00:00' },
      { id: 2, username: 'station', full_name: '农技站值班员', role: 'nongjizhan', category: '数据纠错', content: '部分药剂用量建议标注适用时期。', status: 'pending', reply: '', created_at: '2026-12-25 11:20:00' },
    ],
    sprayTasks: [
      { id: 1, plot_id: 1, plot_name: plots[0].name, plan_date: new Date(nowBase + 2 * 86400000).toISOString().slice(0, 10), chemical: '43% 戊唑醇悬浮剂', dose_per_mu: 18, area_mu: 128.5, aircraft: '植保无人机 T50', pilot: '王飞手', status: 'planned', note: '重点喷下部叶片' },
      { id: 2, plot_id: 2, plot_name: plots[1].name, plan_date: new Date(nowBase + 3 * 86400000).toISOString().slice(0, 10), chemical: '氰烯·戊唑醇', dose_per_mu: 25, area_mu: 86, aircraft: '植保无人机 T40', pilot: '赵飞手', status: 'planned', note: '赤霉病预防窗口' },
    ],
    uavDevices: [
      { sn: 'M3TD-001', name: '巡检无人机 01', kind: 'drone', model: 'Mavic 3T', vendor: 'DJI', firmware: 'v09.02', phase: 'online', status: 'idle', battery: 92, note: '在线待命', updated_at: new Date().toISOString() },
      { sn: 'M3TD-002', name: '巡检无人机 02', kind: 'drone', model: 'M30T', vendor: 'DJI', firmware: 'v07.01', phase: 'demo', status: 'flying', battery: 68, note: '执行航线任务', updated_at: new Date().toISOString() },
      { sn: 'DOCK-001', name: '郑东无人机场', kind: 'dock', model: 'DJI Dock 2', vendor: 'DJI', firmware: 'v03.10', phase: 'online', status: 'online', battery: 100, note: '机巢运行正常', updated_at: new Date().toISOString() },
    ],
    uavMissions: [
      makeMission(1, '郑东示范麦田 1 号 春管巡检', 'open', plots[0], 'M3TD-001', 18),
      makeMission(2, '豫北高产方 2 号 赤霉病专项巡查', 'open', plots[1], 'M3TD-002', 30),
      makeMission(3, '尉氏农场东区 常规苗情巡检', 'done', plots[2], 'M3TD-001', 42),
    ],
    qaHistory: [],
    weatherAdvice: {},
    adminLogs: [
      { action: 'POST /api/detect/', detail: '完成小麦锈病图像诊断', created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') },
      { action: 'POST /api/qa/ask', detail: '循证问答检索 6 条来源', created_at: new Date(Date.now() - 600000).toISOString().slice(0, 19).replace('T', ' ') },
      { action: 'POST /api/auth/login/password', detail: '管理员登录成功', created_at: new Date(Date.now() - 1200000).toISOString().slice(0, 19).replace('T', ' ') },
    ],
    nextIds: { plot: 10, detection: 500, thread: 10, pool: 600, feedback: 10, spray: 10, uavMission: 10, qa: 100 },
  };
}

function makeThread(id, title, status, expertName, expertId, hoursAgo, extraMsg) {
  const created = new Date(Date.now() - hoursAgo * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const messages = [
    { id: id * 100 + 1, thread_id: id, sender_role: 'farmer', sender_name: '示范农户', role: 'user', body: title + '。照片是今天上午在地头拍的。', kind: 'text', created_at: created },
    { id: id * 100 + 2, thread_id: id, sender_role: 'expert', sender_name: expertName || '农技助手', role: 'expert', body: expertName ? '看到了，先别全田普喷。建议下午到田块四周复查中心病株范围，把新叶和下部老叶各拍一张近照发来。' : '', kind: 'text', created_at: created },
  ].filter(m => m.body);
  if (extraMsg === 2) messages.push({ id: id * 100 + 3, thread_id: id, sender_role: 'farmer', sender_name: '示范农户', role: 'user', body: '按您说的补喷了一次，今天看新叶没有继续扩展，谢谢！', kind: 'text', created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
  return { id, title, status, symptom: title, crop: '小麦', region: '河南省郑州市郑东新区', plot_id: 1, plot_name: '郑东示范麦田 1 号', expert_id: expertId, expert_name: expertName, user_id: 1, username: 'farmer', full_name: '示范农户', created_at: created, updated_at: created, unread: status === 'open' ? 1 : 0, messages, deleted: false, close_note: status === 'closed' ? '已复查确认控制，结束服务' : '', accept_minutes: status === 'open' ? null : 6, first_reply_minutes: status === 'open' ? null : 9, closed_minutes: status === 'closed' ? 180 : null };
}

function makeMission(id, name, status, plot, deviceSn, hoursAgo) {
  const created = new Date(Date.now() - hoursAgo * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const imgs = ['/static/demo_samples/sample_15_rust_leaf.jpg', '/static/demo_samples/sample_14_fusarium_field.jpg', '/static/demo_samples/sample_0_healthy_crop.jpg'];
  const frames = Array.from({ length: 10 }, (_, i) => ({ id: id * 100 + i, image_id: `uav${id}frame${i}`, mission_id: id, index: i, image_url: imgs[i % 3], image_path: imgs[i % 3], url: imgs[i % 3], disease: i % 3 === 0 ? '锈病' : i % 4 === 0 ? '赤霉病' : '健康', confidence: 0.82 + (i % 5) * 0.02, latitude: plot.latitude + i * 0.0002, longitude: plot.longitude + i * 0.0003, created_at: created, note: '' }));
  const lesionCount = frames.filter(f => f.disease !== '健康').length;
  return { id, name, status, plot_id: plot.id, plot_name: plot.name, sorties: 2, lesion_count: lesionCount, archived_count: 4, note: '本地复刻巡检任务', region: plot.region, region_code: '410105', latitude: plot.latitude, longitude: plot.longitude, crs: 'gcj02', crs_in: 'gcj02', device_sn: deviceSn, created_at: created, updated_at: created, frame_count: frames.length, frames_total: frames.length, progress: status === 'done' ? 100 : 60, frames, region_source: 'plot' };
}
