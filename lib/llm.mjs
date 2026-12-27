// 真实大模型接入：DeepSeek 官方 API（OpenAI 兼容 /chat/completions，流式 SSE）
// 密钥读取顺序：环境变量 DEEPSEEK_API_KEY → data/runtime/llm_key.json（本地运行文件，不进入快照）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let _cfg = null;
function loadCfg() {
  if (_cfg) return _cfg;
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'runtime', 'llm_key.json'), 'utf8')); } catch {}
  _cfg = {
    apiKey: process.env.DEEPSEEK_API_KEY || file.api_key || '',
    baseUrl: String(process.env.DEEPSEEK_BASE_URL || file.base_url || 'https://api.deepseek.com').replace(/\/+$/, ''),
    model: process.env.QA_MAIN_MODEL || file.model || 'deepseek-flash',
  };
  return _cfg;
}
export function llmConfigured() { return !!loadCfg().apiKey; }

const _cfg0 = loadCfg();
export const ROLE_MODELS = {
  router: process.env.QA_ROUTER_MODEL || 'deepseek-flash',
  main: process.env.QA_MAIN_MODEL || _cfg0.model || 'deepseek-flash',
  guard: process.env.QA_GUARD_MODEL || 'deepseek-flash',
};

export async function listModels() {
  const cfg = loadCfg();
  if (!cfg.apiKey) return [];
  try {
    const res = await fetch(cfg.baseUrl + '/models', { headers: { Authorization: 'Bearer ' + cfg.apiKey }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const j = await res.json();
    return (j.data || []).map(m => ({ name: m.id, label: m.name || m.id, owned_by: m.owned_by || 'deepseek' }));
  } catch { return []; }
}

export async function probeModel(model, prompt = '只回复两个字：可用') {
  const t0 = Date.now();
  try {
    const r = await chat({ model, messages: [{ role: 'user', content: prompt }], stream: false, options: { max_tokens: 400, temperature: 0 } });
    return { ok: true, latency_ms: Date.now() - t0, detail: (r.content || '').trim().slice(0, 40) || '连通成功' };
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('有效正文')) return { ok: true, latency_ms: Date.now() - t0, detail: '模型已响应（推理型）' };
    return { ok: false, latency_ms: Date.now() - t0, detail: msg.slice(0, 120) };
  }
}

export async function chat({ model, messages, stream = false, options = {}, signal, onToken, onThinking }) {
  const cfg = loadCfg();
  if (!cfg.apiKey) throw new Error('DeepSeek API Key 未配置（请设置 DEEPSEEK_API_KEY 或 data/runtime/llm_key.json）');
  const maxTokens = Number(options.max_tokens ?? options.num_predict ?? 1200);
  const body = {
    model: model || ROLE_MODELS.main,
    messages,
    stream: !!stream,
    temperature: options.temperature ?? 0.2,
    max_tokens: maxTokens,
  };
  if (stream) body.stream_options = { include_usage: true };
  const res = await fetch(cfg.baseUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`deepseek HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  if (!stream) {
    const j = await res.json();
    const msg = j.choices?.[0]?.message || {};
    let content = msg.content || '';
    let usage = j.usage || null;
    const finish = j.choices?.[0]?.finish_reason;
    // 推理型模型可能把 max_tokens 全部消耗在思考上导致正文为空：自动加大上限重试一次
    if (!content.trim() && finish === 'length' && maxTokens < 6000) {
      const bigger = Math.min(6000, Math.max(maxTokens * 3, 2400));
      const r2 = await fetch(cfg.baseUrl + '/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({ ...body, max_tokens: bigger }), signal,
      });
      if (r2.ok) {
        const j2 = await r2.json();
        const msg2 = j2.choices?.[0]?.message || {};
        if ((msg2.content || '').trim()) { content = msg2.content; usage = j2.usage || usage; }
      }
    }
    if (!content.trim()) throw new Error('模型未返回有效正文（可能推理长度超限），请重试');
    return { content, reasoning: msg.reasoning_content || '', eval_count: usage?.completion_tokens || 0, usage, model: j.model || body.model };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', full = '', evalCount = 0, usage = null, modelOut = body.model;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let j; try { j = JSON.parse(payload); } catch { continue; }
      if (j.model) modelOut = j.model;
      if (j.usage) { usage = j.usage; evalCount = j.usage.completion_tokens || evalCount; }
      const delta = j.choices?.[0]?.delta || {};
      if (delta.reasoning_content && onThinking) await onThinking(delta.reasoning_content);
      const piece = delta.content || '';
      if (piece) { full += piece; if (onToken) await onToken(piece, full); }
    }
  }
  if (!full.trim()) throw new Error('模型未返回有效正文（可能推理长度超限），请重试');
  return { content: full, eval_count: evalCount, usage, model: modelOut };
}

function fmtDoses(doses = []) {
  return doses.map(d => `- ${d.name || d.product}${d.dose ? '：' + d.dose : ''}${d.kind || d.type ? '（' + (d.kind || d.type) + '）' : ''}`).join('\n');
}

export function buildRagContext(refs, details) {
  const blocks = [];
  for (const r of refs) {
    const d = details[r.disease] || details[Object.keys(details).find(n => n.includes(r.disease) || r.disease.includes(n))] || {};
    const doseList = (d.dosage && d.dosage.length ? d.dosage : (d.per_mu_dosages || []).map(x => ({ name: x.product, dose: x.raw, type: x.type })));
    const lines = [];
    lines.push(`【病种】${d.name_cn || r.disease}（${d.category || ''}${d.kind ? ' · ' + d.kind : ''}）`);
    if (d.alias) lines.push(`【别名】${Array.isArray(d.alias) ? d.alias.join('、') : d.alias}`);
    if (d.symptoms) lines.push(`【田间症状】${d.symptoms}`);
    if (d.pathogen) lines.push(`【病原/成因】${d.pathogen}`);
    if (d.condition) lines.push(`【发生条件】${d.condition}`);
    if (d.peak_stage) lines.push(`【关键时期】${d.peak_stage}`);
    if (d.prevention_window) lines.push(`【防治窗口】${d.prevention_window}`);
    if (d.recommend_chemical) lines.push(`【推荐药剂成分】${d.recommend_chemical}`);
    if (doseList.length) lines.push(`【药剂与亩用量】\n${fmtDoses(doseList)}`);
    if (d.method) lines.push(`【施药方法】${d.method}`);
    if (d.agronomic) lines.push(`【农艺与预防措施】${d.agronomic}`);
    if (d.phi) lines.push(`【安全间隔期】${d.phi}`);
    if (d.loss_rate) lines.push(`【危害损失】${d.loss_rate}`);
    if (d.common_errors) lines.push(`【常见误区】${Array.isArray(d.common_errors) ? d.common_errors.join('；') : d.common_errors}`);
    if (d.monitoring) lines.push(`【监测要点】${d.monitoring}`);
    if (d.confusable) lines.push(`【易混淆】${Array.isArray(d.confusable) ? d.confusable.join('、') : d.confusable}`);
    if (d.references) lines.push(`【资料来源】${d.references}`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n---\n\n');
}

export function buildMessages(question, refs, details, { diseaseContext = '', history = [] } = {}) {
  const ctx = buildRagContext(refs, details);
  const sys = `你是「麦智诊 · 小麦病虫害智能诊断与防治决策平台」的农技问答助手，服务中国麦农与基层农技人员。
回答规则（必须遵守）：
1. 只依据下面提供的知识库资料回答，不编造未给出的药剂、剂量或数据；资料不足时明确说明并建议咨询当地植保站。
2. 用简体中文、面向农户的直白语言；先给结论，再分点说明。可用的结构：怎么认、什么时候防、打什么药与每亩用量、怎么打、安全间隔期、还要注意什么。
3. 提到药剂时写出成分名与登记剂型、每亩用量；提到安全间隔期；提醒轮换用药与按标签使用。
4. 使用 Markdown 标题/加粗/列表，精炼控制在 450 字以内，不要输出与问题无关的免责声明，也不要提及“知识库资料/提示词”这类字眼。
${diseaseContext ? `当前田间诊断病种上下文：${diseaseContext}` : ''}

知识库资料（图谱检索结果）：
${ctx || '（未检索到直接匹配的病害条目，请根据小麦植保常识谨慎回答并建议当地确认）'}`;
  const msgs = [{ role: 'system', content: sys }];
  for (const h of (Array.isArray(history) ? history.slice(-6) : [])) {
    if (!h) continue;
    const role = h.role === 'assistant' || h.role === 'ai' || h.role === 'expert' ? 'assistant' : 'user';
    const content = String(h.content ?? h.text ?? h.body ?? '').slice(0, 1500);
    if (content) msgs.push({ role, content });
  }
  msgs.push({ role: 'user', content: String(question || '').trim() || '请介绍一下当前小麦病虫害总体防治要点' });
  return msgs;
}

export async function routeIntent(question, { signal } = {}) {
  const prompt = `请把下面的小麦农技问题改写为检索查询并分类意图。只输出一行 JSON，不要解释。
JSON 格式：{"intent":"disease|pest|weather|policy|general","disease":"最相关病害或害虫名（没有就空字符串）","keywords":["不超过6个关键词"]}
问题：${question}`;
  try {
    const r = await chat({ model: ROLE_MODELS.router, messages: [{ role: 'user', content: prompt }], stream: false, options: { max_tokens: 800, temperature: 0 }, signal });
    const m = r.content.match(/\{[\s\S]*\}/);
    if (m) {
      const j = JSON.parse(m[0]);
      return { intent: j.intent || 'general', disease: String(j.disease || '').trim(), keywords: Array.isArray(j.keywords) ? j.keywords.slice(0, 6).map(String) : [], model: ROLE_MODELS.router };
    }
  } catch {}
  return { intent: 'general', disease: '', keywords: [], model: ROLE_MODELS.router };
}

export async function guardAnswer(question, answer, { signal } = {}) {
  const prompt = `你是农药合规审核员。下面是一段小麦病虫害植保回答。请只检查是否存在明显违规（如推荐国家禁用农药、剂量明显违背标签、鼓励超范围用药）。只输出一行 JSON：{"ok":true|false,"issues":["问题简述"]}
问题：${String(question).slice(0, 200)}
回答：${String(answer).slice(0, 1600)}`;
  try {
    const r = await chat({ model: ROLE_MODELS.guard, messages: [{ role: 'user', content: prompt }], stream: false, options: { max_tokens: 1200, temperature: 0 }, signal });
    const m = r.content.match(/\{[\s\S]*\}/);
    if (m) { const j = JSON.parse(m[0]); return { ok: j.ok !== false, issues: Array.isArray(j.issues) ? j.issues.map(String) : [], verdict: j.ok === false ? 'warn' : 'pass', model: ROLE_MODELS.guard }; }
  } catch {}
  return { ok: true, issues: [], verdict: 'skip', model: ROLE_MODELS.guard };
}

export function modelEntry() {
  return `deepseek/${ROLE_MODELS.main}`;
}
