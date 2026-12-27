// 真实知识图谱 + 检索：从 62 种小麦病害完整档案（公开知识库）构建实体关系图，并提供 BM25/词频混合检索与图邻居扩展
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname));

function normText(x) {
  return String(x ?? '').replace(/\s+/g, ' ').trim();
}

function parseVarieties(v) {
  if (Array.isArray(v)) return v.map(normText).filter(Boolean);
  const s = normText(v);
  if (!s) return [];
  return s.split(/[、，,；;\/]/).map(x => x.trim()).filter(x => x && x.length <= 12).slice(0, 6);
}

function chemBase(name) {
  return String(name || '').replace(/^\s*\d+(\.\d+)?%/, '').replace(/^\s*\d+\s*克\/升/, '').replace(/(悬浮剂|可湿性粉剂|水分散粒剂|乳油|微乳剂|可溶液剂|水乳剂|种子处理.*|颗粒剂)/g, '').trim();
}

export function buildGraph(details) {
  const nodes = new Map();
  const edges = [];
  const addNode = (id, type, label, extra = {}) => {
    if (!nodes.has(id)) nodes.set(id, { id, type, label, ...extra });
    return id;
  };
  const addEdge = (from, to, type, extra = {}) => {
    if (!nodes.has(from) || !nodes.has(to)) return;
    edges.push({ from, to, type, ...extra });
  };
  const diseaseNames = Object.keys(details);
  const byName = new Map(Object.entries(details));

  for (const name of diseaseNames) {
    const d = details[name];
    addNode('Disease::' + name, 'Disease', name, { category: d.category, kind: d.kind, severity: d.severity });
  }
  for (const name of diseaseNames) {
    const d = details[name];
    const doseList = (d.dosage && d.dosage.length ? d.dosage : (d.per_mu_dosages || []).map(x => ({ name: x.product, dose: x.raw || `${x.min}-${x.max} ${x.unit || ''}` }))).filter(x => x && x.name);
    const seenChem = new Set();
    doseList.forEach((c, idx) => {
      const base = chemBase(c.name) || normText(c.name);
      const cid = addNode('Chemical::' + base, 'Chemical', base, { product: normText(c.name) });
      addEdge('Disease::' + name, cid, 'treated_by', { dose: normText(c.dose), kind: normText(c.type), product: normText(c.name), order: idx });
      seenChem.add(cid);
    });
    if (d.symptoms) {
      const sid = addNode('Symptom::' + normText(d.symptoms), 'Symptom', normText(d.symptoms).slice(0, 28));
      addEdge('Disease::' + name, sid, 'has_symptom');
    }
    if (d.pathogen) {
      const pid = addNode('Pathogen::' + normText(d.pathogen), 'Pathogen', normText(d.pathogen).slice(0, 28));
      addEdge('Disease::' + name, pid, 'caused_by');
    }
    if (d.condition) {
      const cid = addNode('Condition::' + normText(d.condition), 'Condition', normText(d.condition).slice(0, 24));
      addEdge('Disease::' + name, cid, 'develops_under');
    }
    if (d.part) {
      const pid = addNode('Part::' + normText(d.part), 'Part', normText(d.part));
      addEdge('Disease::' + name, pid, 'affects_part');
    }
    if (d.peak_stage) {
      const sid = addNode('Stage::' + normText(d.peak_stage), 'Stage', normText(d.peak_stage).slice(0, 24));
      addEdge('Disease::' + name, sid, 'peak_at');
    }
    if (d.agronomic) {
      const mid = addNode('Measure::' + normText(d.agronomic), 'Measure', normText(d.agronomic).slice(0, 24));
      addEdge('Disease::' + name, mid, 'prevented_by');
    }
    for (const v of parseVarieties(d.resistant_varieties).slice(0, 4)) {
      const vid = addNode('Variety::' + v, 'Variety', v);
      addEdge('Disease::' + name, vid, 'managed_by_variety');
    }
    const conf = Array.isArray(d.confusable) ? d.confusable : (d.confusable ? String(d.confusable).split(/[、，,]/) : []);
    for (const c of conf) {
      const cn = normText(c);
      const target = diseaseNames.find(n => n === cn) || diseaseNames.find(n => n.includes(cn) || cn.includes(n));
      if (target && target !== name) addEdge('Disease::' + name, 'Disease::' + target, 'confused_with', { label: cn });
    }
    if (d.references) {
      const rid = addNode('Reference::' + normText(d.references), 'Reference', normText(d.references).slice(0, 30));
      addEdge('Disease::' + name, rid, 'cites');
    }
  }
  // 同名别名/通用名桥接：如"小麦条锈病"与"条锈病"、"锈病"的别名关系
  for (const name of diseaseNames) {
    const d = details[name];
    const aliases = [];
    if (Array.isArray(d.alias)) aliases.push(...d.alias);
    else if (d.alias) aliases.push(...String(d.alias).split(/[、，,;；\s]+/));
    for (const a of aliases.map(normText).filter(x => x && x !== name && x.length <= 12)) {
      const target = diseaseNames.find(n => n === a);
      if (target && target !== name) addEdge('Disease::' + name, 'Disease::' + target, 'alias_of', { label: a });
    }
  }
  return { nodes: [...nodes.values()], edges, built_at: new Date().toISOString() };
}

export function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const toks = new Set();
  // 英文词
  for (const m of s.matchAll(/[a-z][a-z0-9_]{1,}/g)) toks.add(m[0]);
  // 中文 2-gram + 单字（对领域词噪声可接受）
  const zh = s.replace(/[^\u4e00-\u9fff]/g, ' ');
  for (const seg of zh.split(/\s+/)) {
    if (!seg) continue;
    for (let i = 0; i < seg.length; i++) {
      if (i < seg.length - 1) toks.add(seg.slice(i, i + 2));
      toks.add(seg[i]);
    }
  }
  return toks;
}

export function makeRetriever(details, graph) {
  const names = Object.keys(details);
  const docs = names.map((name, idx) => {
    const d = details[name];
    const doseText = (d.dosage || []).map(c => `${c.name} ${c.dose} ${c.type || ''}`).join('；');
    const parts = [name, d.name_en, d.alias, d.category, d.kind, d.part, d.severity, d.symptoms, d.pathogen, d.peak_stage, d.condition, d.monitoring, d.prevention_window, d.farmer_summary, d.recommend_chemical, doseText, d.method, d.agronomic, Array.isArray(d.common_errors) ? d.common_errors.join(' ') : '', d.phi, Array.isArray(d.confusable) ? d.confusable.join(' ') : d.confusable, d.loss_rate, d.references].map(normText).join(' \n');
    return { idx, name, d, text: parts, toks: tokenize(parts) };
  });
  const df = new Map();
  for (const doc of docs) for (const t of doc.toks) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length;
  const avgLen = docs.reduce((s, d) => s + d.toks.size, 0) / N;

  const adj = new Map();
  for (const e of graph.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e);
  }

  function bm25(query, doc) {
    const qToks = tokenize(query);
    let score = 0;
    for (const t of qToks) {
      const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
      let tf = 0;
      for (const dt of doc.toks) if (dt === t) tf++;
      if (!tf) continue;
      const k1 = 1.2, b = 0.6;
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * doc.toks.size / avgLen));
    }
    // 名称/别名整体命中加权
    const q = String(query || '');
    if (q.includes(doc.name)) score += 12;
    const alias = Array.isArray(doc.d.alias) ? doc.d.alias : (doc.d.alias ? [doc.d.alias] : []);
    for (const a of alias) if (a && q.includes(a)) score += 6;
    if (q.includes(doc.name.replace(/^小麦/, '')) && doc.name.length > 3) score += 3;
    return score;
  }

  function retrieve(query, { k = 5, expand = true } = {}) {
    const q = normText(query);
    const scored = docs.map(doc => ({ doc, score: bm25(q, doc) })).filter(x => x.score > 0.15).sort((a, b) => b.score - a.score);
    let picked = scored.slice(0, k);
    if (expand && picked.length) {
      // 图邻居扩展：对 Top1 的混淆病害附加低权重候选（从 confused_with / alias_of 边）
      const top = picked[0].doc.name;
      const know = new Set(picked.map(p => p.doc.name));
      for (const e of (adj.get('Disease::' + top) || [])) {
        if (!['confused_with', 'alias_of'].includes(e.type)) continue;
        const nb = e.to.replace('Disease::', '');
        if (know.has(nb)) continue;
        const nbDoc = docs.find(d => d.name === nb);
        if (nbDoc) { picked.push({ doc: nbDoc, score: Math.max(0.2, picked[picked.length - 1].score * 0.45), via: `graph:${e.type}` }); know.add(nb); }
        if (picked.length >= k + 2) break;
      }
    }
    return picked.map((p, i) => {
      const d = p.doc.d;
      const doses = (d.dosage && d.dosage.length ? d.dosage : (d.per_mu_dosages || []).map(x => ({ name: x.product, dose: x.raw, type: x.type }))).slice(0, 6).map(c => ({ name: normText(c.name), product: normText(c.name), dose: normText(c.dose), kind: normText(c.type || ''), phi: normText(d.phi), role: '药剂' }));
      return {
        disease: p.doc.name, label: p.doc.name, node_type: '病害', node_id: 'Disease::' + p.doc.name,
        source: '小麦病害百科（平台知识库）', references: normText(d.references), score: Number(Math.min(1, p.score / (scored[0]?.score || 1)).toFixed(3)),
        excerpt: normText([d.symptoms, d.condition].filter(Boolean).join(' ')).slice(0, 280), path: p.doc.name, doses,
        ...(p.via ? { via: p.via } : {}),
      };
    });
  }

  // 纯 TF-IDF 余弦基线（与混合检索对比用）
  function tfidfRank(q, k) {
    const qToks = tokenize(q);
    const scored = docs.map(doc => {
      let s = 0, qn = 0, dn = 0;
      for (const t of qToks) {
        const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
        qn += idf * idf;
        if (doc.toks.has(t)) { s += idf * idf; dn += idf * idf; }
      }
      return { name: doc.name, score: (qn && dn) ? s / Math.sqrt(qn * dn) : 0 };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    return scored.slice(0, k).map(x => x.name);
  }

  function evaluate(k = 3) {
    const cases = [
      ['小麦锈病怎么治', '锈病'], ['赤霉病防治窗口', '赤霉病'], ['蚜虫用什么药', '蚜虫'],
      ['白粉病是怎么发生的', '白粉病'], ['纹枯病打什么药', '纹枯病'], ['小麦叶锈病症状', '小麦叶锈病'],
      ['条锈病和叶锈病怎么区分', '小麦条锈病'], ['黑穗病防治方法', '黑穗病'], ['全蚀病是什么原因', '全蚀病'],
      ['颖枯病用什么药', '小麦颖枯病'], ['小麦红蜘蛛怎么防', '麦蜘蛛'], ['黄矮病怎么传播', '小麦黄矮病'],
      ['赤霉病毒素有什么危害', '赤霉病'], ['小麦吸浆虫防治', '小麦吸浆虫'], ['叶斑病症状', '叶斑病'],
    ];
    let hits = 0, mrrSum = 0;
    let tHits = 0, tMrrSum = 0;
    const rows = [];
    const t0 = Date.now();
    let tCost = 0;
    for (const [q, expect] of cases) {
      const res = retrieve(q, { k, expand: false });
      const rank = res.findIndex(r => r.disease === expect || r.disease.includes(expect) || expect.includes(r.disease));
      const hit = rank >= 0;
      if (hit) { hits++; mrrSum += 1 / (rank + 1); }
      const ts = Date.now();
      const tr = tfidfRank(q, k);
      tCost += Date.now() - ts;
      const tRank = tr.findIndex(n => n === expect || n.includes(expect) || expect.includes(n));
      if (tRank >= 0) { tHits++; tMrrSum += 1 / (tRank + 1); }
      rows.push({ query: q, expect, hit, rank: hit ? rank + 1 : null, top: res.map(r => r.disease).slice(0, 3), tfidf_top: tr.slice(0, 3), tfidf_hit: tRank >= 0 });
    }
    const elapsed = Date.now() - t0;
    return {
      k, queries: cases.length,
      hit_rate: Number((hits / cases.length).toFixed(4)), mrr: Number((mrrSum / cases.length).toFixed(4)), recall_at_k: Number((hits / cases.length).toFixed(4)),
      items: rows,
      modes: {
        hybrid: { recall: Number((hits / cases.length).toFixed(4)), mrr: Number((mrrSum / cases.length).toFixed(4)), hits, total: cases.length, took_ms: elapsed - tCost },
        tfidf: { recall: Number((tHits / cases.length).toFixed(4)), mrr: Number((tMrrSum / cases.length).toFixed(4)), hits: tHits, total: cases.length, took_ms: tCost },
      },
    };
  }

  return { retrieve, evaluate, docs, stats: { documents: docs.length, vocab: df.size } };
}

export function loadKnowledge(dataDir) {
  const detailsFile = path.join(dataDir, 'knowledge', 'disease_details.json');
  const details = JSON.parse(fs.readFileSync(detailsFile, 'utf8'));
  const graphFile = path.join(dataDir, 'knowledge', 'graph.json');
  let graph;
  if (fs.existsSync(graphFile)) {
    try { graph = JSON.parse(fs.readFileSync(graphFile, 'utf8')); } catch { graph = null; }
  }
  if (!graph) {
    graph = buildGraph(details);
    fs.writeFileSync(graphFile, JSON.stringify(graph, null, 1));
  }
  const retriever = makeRetriever(details, graph);
  return { details, graph, retriever };
}
