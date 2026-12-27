(function () {
  "use strict";
  if (window.__MZ_CHAT_PASTE_V1__) return;
  window.__MZ_CHAT_PASTE_V1__ = true;

  var STYLE_ID = "mz-cp-style";
  var LIST_SEL = ".mz-chat-list";
  var TOAST_ID = "mz-cp-toast";
  var toastTimer = null;

  var state = { busy: false };
  var pendingContext = "";
  var cards = [];              // [{ id, html }]，用于重挂
  var observer = null;
  var timer = null;

  var CSS = [
    "#" + TOAST_ID + "{position:fixed;left:50%;bottom:80px;transform:translate(-50%,12px);z-index:9999;",
    "max-width:min(520px,88vw);padding:10px 16px;border-radius:10px;background:rgba(47,58,34,.94);color:#fff;",
    "font-size:calc(13px * var(--mz-fs,1));line-height:1.6;box-shadow:0 10px 26px rgba(0,0,0,.22);opacity:0;pointer-events:none;",
    "transition:opacity .22s,transform .22s}",
    "#" + TOAST_ID + ".show{opacity:1;transform:translate(-50%,0)}",
    "#" + TOAST_ID + ".err{background:rgba(176,58,40,.95)}",
    ".mz-cp-card .mz-cp-h{font-weight:600;margin-bottom:6px}",
    ".mz-cp-card .mz-cp-sec{margin-top:8px}",
    ".mz-cp-card .mz-cp-sec b{color:#3f6d1c}",
    ".mz-cp-card table{width:100%;border-collapse:collapse;margin-top:6px;font-size:calc(12.5.5px * var(--mz-fs,1))}",
    ".mz-cp-card th,.mz-cp-card td{text-align:left;padding:5px 6px;border-bottom:1px dashed rgba(134,207,82,.32);vertical-align:top}",
    ".mz-cp-card th{color:#7b8a68;font-weight:500;white-space:nowrap}",
    ".mz-cp-card .mz-cp-tag{display:inline-block;font-size:calc(11.5px * var(--mz-fs,1));border-radius:6px;padding:1px 6px;margin-left:6px}",
    ".mz-cp-card .mz-cp-tag.ok{color:#2f6a12;background:#eaf7dc}",
    ".mz-cp-card .mz-cp-tag.no{color:#8a6a20;background:#fdf6e3}",
    ".mz-cp-card .mz-cp-note{margin-top:8px;font-size:calc(12px * var(--mz-fs,1));color:#7b8a68;line-height:1.7}",
    ".mz-cp-card .mz-cp-body{white-space:pre-wrap;line-height:1.7}",
    ".mz-cp-card .mz-cp-img{margin:2px 0 10px}",
    ".mz-cp-card .mz-cp-img img{display:block;max-width:100%;max-height:260px;border-radius:10px;",
    "border:1px solid rgba(134,207,82,.35);box-shadow:0 2px 10px rgba(0,0,0,.08);cursor:zoom-in;background:#fff}"
  ].join("");

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function round2(v) { return Math.round(v * 100) / 100; }
  function token() {
    try { return localStorage.getItem("token") || ""; } catch (e) { return ""; }
  }
  function onChatPage() { return (location.hash || "").indexOf("#/chat") === 0; }

  function toast(msg, isErr) {
    if (!document.body) return;
    injectStyle();
    var t = document.getElementById(TOAST_ID);
    if (!t) { t = document.createElement("div"); t.id = TOAST_ID; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = (isErr ? "err " : "") + "show";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = isErr ? "err" : ""; }, 3200);
  }

  function parseErr(status, text) {
    var detail = "";
    try { detail = (JSON.parse(text) || {}).detail || ""; } catch (e) { detail = ""; }
    var err = new Error(detail || ("HTTP " + status));
    err.status = status;
    return err;
  }

  function postDetect(file) {
    var fd = new FormData();
    fd.append("file", file, "paste.jpg");
    return fetch("/api/detect/", {
      method: "POST",
      headers: token() ? { "Authorization": "Bearer " + token() } : {},
      body: fd
    }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) throw parseErr(r.status, t);
        try { return JSON.parse(t); } catch (e) { throw parseErr(r.status, t); }
      });
    });
  }

  function postVision(file, detections, hint) {
    var fd = new FormData();
    fd.append("file", file, "paste.jpg");
    if (hint) fd.append("hint", String(hint).slice(0, 500));
    try { fd.append("detections", JSON.stringify((detections || []).slice(0, 5))); } catch (e) { /* 忽略 */ }
    return fetch("/api/vision/analyze", {
      method: "POST",
      headers: token() ? { "Authorization": "Bearer " + token() } : {},
      body: fd
    }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) throw parseErr(r.status, t);
        try { return JSON.parse(t); } catch (e) { throw parseErr(r.status, t); }
      });
    });
  }

  function positionText(d) {
    if (d && d.position_label) return String(d.position_label);
    var h = d && d.pos_band_h, v = d && d.pos_band_v;
    var H_CN = { left: "左侧", mid_left: "偏左", center: "中部", mid_right: "偏右", right: "右侧" };
    var V_CN = { top: "上部", middle: "中部", bottom: "下部" };
    if (!h && !v && d && d.bbox_norm && d.bbox_norm.length >= 4) {
      var cx = (Number(d.bbox_norm[0]) + Number(d.bbox_norm[2])) / 2;
      var cy = (Number(d.bbox_norm[1]) + Number(d.bbox_norm[3])) / 2;
      h = cx < 20 ? "left" : cx < 40 ? "mid_left" : cx < 60 ? "center" : cx < 80 ? "mid_right" : "right";
      v = cy < 33 ? "top" : cy < 66 ? "middle" : "bottom";
    }
    var label = (v === "middle" && h === "center") ? "中部" : ((V_CN[v] || "") + (h === "center" ? "" : (H_CN[h] || "")));
    return label ? label : "位置未知";
  }

  function detectionTable(dets) {
    if (!dets.length) return "";
    var rows = "";
    for (var i = 0; i < dets.length; i++) {
      var d = dets[i] || {};
      var name = d.class_cn || d.disease_type || d.class_name || d.class || "未知";
      var cf = Number(d.confidence || 0);
      rows += "<tr><td>#" + (i + 1) + "</td><td>" + esc(name) + "</td><td>"
        + esc(positionText(d)) + "</td><td>" + (cf * 100).toFixed(1) + "%</td></tr>";
    }
    return "<table><thead><tr><th>#</th><th>病虫害类型</th><th>位置</th><th>置信度</th></tr></thead><tbody>"
      + rows + "</tbody></table>";
  }

  function imgBlock(imgUrl) {
    if (!imgUrl) return "";
    return '<div class="mz-cp-img"><img src="' + esc(imgUrl)
      + '" alt="本次分析的图片" onclick="window.open(this.src)"></div>';
  }

  function buildCard(detect, vision, visionState, imgUrl) {
    var dets = (detect && detect.detections) || [];
    var count = (detect && detect.lesion_count != null) ? detect.lesion_count : dets.length;
    var topName = dets.length ? (dets[0].class_cn || dets[0].disease_type || dets[0].class_name || "未知") : "";
    var html = '<div class="mz-cp-card">';
    html += '<div class="mz-cp-h">图片分析</div>';
    html += imgBlock(imgUrl);

    if (!dets.length) {
      html += '<div class="mz-cp-body">本次图片<strong>未检出病灶区域</strong>。</div>'
        + '<div class="mz-cp-note">建议补拍「叶片 + 周围田块背景」的实景照后重试；未检出时不触发视觉解读，避免给出无依据结论。</div>';
      html += "</div>";
      return { html: html, context: "" };
    }

    html += '<div class="mz-cp-sec"><b>检测结果</b>：共 ' + esc(count) + " 处病灶"
      + (topName ? ("，首要疑点：" + esc(topName)) : "") + "</div>";
    html += detectionTable(dets);

    if (visionState === "ok" && vision) {
      var vd = vision.verdict || null;
      var tag = vd ? ('<span class="mz-cp-tag ' + (vd.agree ? "ok" : "no") + '">'
        + esc(vd.level || "") + (vd.agree ? " · 与本地一致" : " · 与本地不一致") + "</span>") : "";
      html += '<div class="mz-cp-sec"><b>视觉解读</b>'
        + (vision.model ? ("（" + esc(vision.model) + "）") : "") + tag + "</div>";
      var analysis = vision.analysis || "";
      html += '<div class="mz-cp-body">' + esc(analysis || "（模型未返回解读正文）") + "</div>";
      if (vd && vd.name) html += '<div class="mz-cp-note">模型判读：' + esc(vd.name) + "</div>";
    } else if (visionState === "unavailable") {
      html += '<div class="mz-cp-sec"><b>视觉解读</b>'
        + '<span class="mz-cp-tag no">本轮未接入视觉解读</span></div>'
        + '<div class="mz-cp-note">视觉模型当前不可用（未配置或临时故障），仅呈现本地检测结果；'
        + '这不代表结论已被视觉确认，请以后续接入视觉或专家复核为准。</div>';
    } else if (visionState === "error") {
      html += '<div class="mz-cp-sec"><b>视觉解读</b>'
        + '<span class="mz-cp-tag no">解读失败</span></div>'
        + '<div class="mz-cp-note">视觉解读调用失败，仅呈现本地检测结果，未编造解读内容。</div>';
    }
    html += "</div>";

    var ctx = (vision && vision.verdict && vision.verdict.name) ? vision.verdict.name : topName;
    return { html: html, context: ctx };
  }

  function upsertCard(id, html) {
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].id === id) { cards[i].html = html; return; }
    }
    cards.push({ id: id, html: html });
  }

  function mountCards() {
    if (!onChatPage()) return;
    var list = document.querySelector(LIST_SEL);
    if (!list) return;
    injectStyle();
    for (var i = 0; i < cards.length; i++) {
      var node = document.getElementById(cards[i].id);
      if (!node) {
        node = document.createElement("div");
        node.id = cards[i].id;
        node.className = "mz-msg is-ai";
        node.innerHTML = '<div class="mz-bubble">' + cards[i].html + "</div>";
        list.appendChild(node);
      } else if (node.innerHTML.indexOf(cards[i].html) < 0) {
        node.innerHTML = '<div class="mz-bubble">' + cards[i].html + "</div>";
      }
    }
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; try { mountCards(); } catch (e) { /* 静默兜底 */ } }, 120);
  }

  function run(file) {
    if (state.busy) { toast("正在分析上一张图片，请稍候…", true); return; }
    state.busy = true;
    var id = "mz-cp-" + Date.now();
    var imgUrl = "";
    try { imgUrl = URL.createObjectURL(file); } catch (e) { imgUrl = ""; }
    upsertCard(id, '<div class="mz-cp-card"><div class="mz-cp-h">图片分析</div>'
      + imgBlock(imgUrl)
      + '<div class="mz-cp-body">正在检测病灶…</div></div>');
    schedule();

    postDetect(file).then(function (detect) {
      var dets = (detect && detect.detections) || [];
      if (!dets.length) {
        var built0 = buildCard(detect, null, "none", imgUrl);
        upsertCard(id, built0.html);
        schedule();
        state.busy = false;
        return null;
      }
      upsertCard(id, '<div class="mz-cp-card"><div class="mz-cp-h">图片分析</div>'
        + imgBlock(imgUrl)
        + '<div class="mz-cp-body">已检出 ' + dets.length + " 处病灶，正在请求视觉解读…</div></div>");
      schedule();
      return postVision(file, dets, "").then(function (vision) {
        var built = buildCard(detect, vision, "ok", imgUrl);
        upsertCard(id, built.html);
        if (built.context) pendingContext = built.context;
        schedule();
        state.busy = false;
      }).catch(function (e) {
        var vs = (e.status === 502 || e.status === 503) ? "unavailable" : "error";
        var built = buildCard(detect, null, vs, imgUrl);
        upsertCard(id, built.html);
        schedule();
        state.busy = false;
      });
    }).catch(function (e) {
      var msg = (e.status === 401)
        ? (token() ? "登录状态已失效，请重新登录后再试" : "请先登录后再使用图片分析（当前未登录）")
        : ("图片检测失败：" + (e.message || "未知错误"));
      var built = { html: '<div class="mz-cp-card"><div class="mz-cp-h">图片分析</div>'
        + imgBlock(imgUrl)
        + '<div class="mz-cp-body">' + esc(msg) + "</div></div>" };
      upsertCard(id, built.html);
      schedule();
      toast(msg, true);
      state.busy = false;
    });
  }

  function pick(e) {
    var items = (e.clipboardData && e.clipboardData.items) || [];
    var hasFile = false, image = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        hasFile = true;
        if (items[i].type && items[i].type.indexOf("image/") === 0) {
          image = items[i].getAsFile();
          break;
        }
      }
    }
    return { hasFile: hasFile, image: image };
  }

  function onPaste(e) {
    try {
      if (!onChatPage()) return;
      var r = pick(e);
      if (r.image) {
        if (e.preventDefault) e.preventDefault();
        toast("已粘贴图片，开始识别…");
        run(r.image);
      } else if (r.hasFile) {
        if (e.preventDefault) e.preventDefault();
        toast("暂不支持该类型，请粘贴图片", true);
      }
    } catch (err) { /* 静默 */ }
  }

  function injectContext(input, init) {
    try {
      if (!pendingContext) return init;
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.indexOf("/api/qa/stream") < 0) return init;
      if (!init || typeof init.body !== "string") return init;
      var body = JSON.parse(init.body);
      if (body && !body.disease_context) {
        body.disease_context = pendingContext;
        var next = {};
        for (var k in init) { if (Object.prototype.hasOwnProperty.call(init, k)) next[k] = init[k]; }
        next.body = JSON.stringify(body);
        return next;
      }
    } catch (e) { /* 解析失败即不注入，退化为「不带上文」，不影响主流程 */ }
    return init;
  }

  function installFetchHook() {
    if (window.__MZ_CHAT_CTX_HOOK__ || typeof window.fetch !== "function") return;
    window.__MZ_CHAT_CTX_HOOK__ = true;
    var orig = window.fetch;
    window.fetch = function (input, init) {
      try {
        var next = injectContext(input, init);
        return orig.call(this, input, next);
      } catch (e) {
        return orig.apply(this, arguments);
      }
    };
  }

  function start() {
    injectStyle();
    installFetchHook();
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("hashchange", function () { schedule(); });
    if (!observer) {
      observer = new MutationObserver(function () { schedule(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
    schedule();
    setInterval(schedule, 1500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
