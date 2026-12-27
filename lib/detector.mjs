// 真实 YOLO 检测接入：调用本地 Python 推理服务（inference/serve.py），用 62 种病害档案组装原站兼容响应
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INFER_BASE = process.env.INFER_URL || 'http://127.0.0.1:4180';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const METRICS_FILE = path.join(ROOT, 'inference', 'models', 'metrics.json');

export function loadMetrics() {
  try { return JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8')); } catch { return {}; }
}

export async function inferHealth() {
  try {
    const r = await fetch(INFER_BASE + '/health', { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : { ok: false };
  } catch (e) { return { ok: false, detail: String(e?.message || e) }; }
}

export async function inferPredict({ buffer, mode = 'all', conf = 0.25, iou = 0.45, imgsz = 416 }) {
  const payload = { image_base64: buffer.toString('base64'), mode, conf, iou, imgsz };
  const r = await fetch(INFER_BASE + '/predict', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) throw new Error(`推理服务返回 HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return await r.json();
}

// 统一类别名 → 知识档案键（如存在同名直接命中）
function detailFor(classCn, details) {
  if (!details) return {};
  if (details[classCn]) return details[classCn];
  const alias = { '条锈病': '小麦条锈病', '叶锈病': '小麦叶锈病', '颖枯病': '小麦颖枯病', '红蜘蛛': '麦蜘蛛', '散黑穗病': '黑穗病' };
  if (alias[classCn] && details[alias[classCn]]) return details[alias[classCn]];
  const hit = Object.keys(details).find(k => k.includes(classCn) || classCn.includes(k));
  return hit ? details[hit] : {};
}

function perMuFromDosage(d) {
  if (Array.isArray(d.per_mu_dosages) && d.per_mu_dosages.length) return d.per_mu_dosages;
  return (d.dosage || []).map(x => {
    const m = String(x.dose || '').match(/(\d+(?:\.\d+)?)\s*[—\-~至到]\s*(\d+(?:\.\d+)?)\s*([^\d\s]+)/);
    const single = String(x.dose || '').match(/(\d+(?:\.\d+)?)\s*([^\d\s]+)/);
    return { product: x.name, raw: x.dose, type: x.type || '', min: m ? Number(m[1]) : (single ? Number(single[1]) : null), max: m ? Number(m[2]) : (single ? Number(single[1]) : null), unit: m ? m[3] : (single ? single[2] : '') };
  });
}

function posLabel(x, y) {
  const h = x < 33 ? 'left' : x < 66 ? 'center' : 'right';
  const v = y < 33 ? 'top' : y < 66 ? 'middle' : 'bottom';
  const zone = `${v}_${h}`;
  const vCn = { top: '上部', middle: '中部', bottom: '下部' }[v];
  const hCn = { left: '左侧', center: '', right: '右侧' }[h];
  return { zone, label: hCn ? `${vCn}${hCn}` : vCn, pos_band_h: h, pos_band_v: v };
}

export function buildDetectionPayload({ predict, details, metrics, mode = 'all', imageId, imgUrl, logId }) {
  const cls = predict.detections || [];
  const detections = cls.map((d, i) => {
    const det = detailFor(d.class_cn, details);
    const name = det.name_cn || d.class_cn;
    const isHealthy = name === '健康';
    const bn = d.bbox_norm || [0, 0, 0, 0];
    const cx = Number((bn[0] + bn[2] / 2).toFixed(2));
    const cy = Number((bn[1] + bn[3] / 2).toFixed(2));
    const pos = posLabel(cx, cy);
    const dosage = det.dosage || [];
    const chemList = String(det.recommend_chemical || '').split(/[、，,]/).map(x => x.trim()).filter(Boolean);
    const fused = String(d.model || '').includes('+');
    return {
      class_name: det.name_en || d.class_cn, class_cn: name, confidence: Number((d.confidence || 0).toFixed(4)),
      confidence_basis: 'model', model: d.model || 'generic', bbox: d.bbox, bbox_norm: bn,
      wbf_agreement: fused ? 2 : null, wbf_fused: fused ? true : null,
      severity: det.severity || '', symptoms: det.symptoms || '', pathogen: det.pathogen || '', category: det.category || '',
      peak_stage: det.peak_stage || '', condition: det.condition || '', recommend_chemical: det.recommend_chemical || '',
      chemical_list: chemList, dosage, per_mu_dosages: perMuFromDosage(det), method: det.method || '',
      agronomic: det.agronomic || '', phi: det.phi || '', loss_rate: det.loss_rate || '',
      confusable: det.confusable || [], farmer_summary: det.farmer_summary || '', resistant_varieties: det.resistant_varieties || '',
      references: det.references || '', center_x_pct: cx, center_y_pct: cy,
      pos_band_h: pos.pos_band_h, pos_band_v: pos.pos_band_v, position_zone: pos.zone, position_label: pos.label,
      area_pct: Number(((bn[2] * bn[3]) / 100).toFixed(2)), pool_id: null,
      ...(isHealthy ? { advice: det.farmer_summary || '未发现明显病斑，保持常规巡查。' } : {}),
    };
  });
  const lesionCount = detections.filter(d => d.class_cn !== '健康').length;
  const maxConf = detections.filter(d => d.class_cn !== '健康').reduce((m, d) => Math.max(m, d.confidence), 0);
  const gm = metrics?.generic || {};
  const ebs = metrics?.ebs || {};
  const acbg = metrics?.acbg || {};
  const specialized_models = [
    { key: 'fusarium_head_blight', model_key: 'ebs', name: 'EBS-YOLO（赤霉病专用）', role: '赤霉病单类专用检测模型：在公开小麦病害检测数据集上由通用权重微调，轻量高召回，与通用模型并行融合', map: ebs.mAP50 ?? null, map50: ebs.mAP50 ?? null, map50_95: ebs.mAP50_95 ?? null, imgsz: ebs.imgsz || 416, epochs: ebs.epochs || null, weight: ebs.weight || 'ebs_yolo.pt', trained_at: ebs.trained_at || null },
    { key: 'rust', model_key: 'acbg', name: 'YOLO-ACBG（条锈病专用）', role: '条锈病单类专用检测模型：在公开小麦病害检测数据集上由通用权重微调，针对细小条锈病斑精细检测', map: acbg.mAP50 ?? null, map50: acbg.mAP50 ?? null, map50_95: acbg.mAP50_95 ?? null, imgsz: acbg.imgsz || 416, epochs: acbg.epochs || null, weight: acbg.weight || 'yolo_acbg.pt', trained_at: acbg.trained_at || null },
  ];
  const genericClasses = (gm.classes || []).length || 11;
  return {
    image_id: imageId, image_url: imgUrl, log_id: logId || null,
    image_width: predict.image_width, image_height: predict.image_height,
    engine: gm.weight || 'yolov8-best.pt', took_ms: predict.took_ms || 0,
    lesion_count: lesionCount, architecture: 'cascade',
    generic_name: `YOLOv8 通用检测模型（${genericClasses} 类）`,
    specialized_models, mode, models_used: predict.models_used || [],
    detections,
    clip: { ready: false, reason: '本机未启用图文二次校验（可通过视觉大模型扩展）', backend: 'auto' },
    review_hint: (lesionCount > 0 && maxConf < 0.5) ? '低置信样本将进入复核池，由农技站复核后用于模型迭代' : '',
    input_quality: predict.input_quality || { sharpness: null, dark_ratio: null, background_ratio: null, lab_like: false, reasons: [] },
    class_rules: {}, device: predict.device || null,
  };
}
