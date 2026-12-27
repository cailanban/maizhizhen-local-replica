(function () {
  "use strict";
  if (window.__MZ_DETECT_PASTE_V1__) return;
  window.__MZ_DETECT_PASTE_V1__ = true;

  var STYLE_ID = "mz-dp-style";
  var TOAST_ID = "mz-dp-toast";
  var PREVIEW_ID = "mz-dp-preview";
  var toastTimer = null;

  var CSS = [
    "#" + TOAST_ID + "{position:fixed;left:50%;bottom:84px;transform:translate(-50%,12px);z-index:9999;",
    "max-width:min(520px,88vw);padding:10px 16px;border-radius:10px;background:rgba(47,58,34,.94);color:#fff;",
    "font-size:calc(13px * var(--mz-fs,1));line-height:1.6;box-shadow:0 10px 26px rgba(0,0,0,.22);opacity:0;pointer-events:none;",
    "transition:opacity .22s,transform .22s}",
    "#" + TOAST_ID + ".show{opacity:1;transform:translate(-50%,0)}",
    "#" + TOAST_ID + ".err{background:rgba(176,58,40,.95)}",
    "#" + PREVIEW_ID + "{position:fixed;right:18px;bottom:84px;z-index:9999;padding:8px;border-radius:12px;",
    "background:var(--mz-surface,#fff);border:1px solid var(--mz-border,#d9e3c6);box-shadow:0 10px 26px rgba(70,92,40,.16);",
    "opacity:0;transform:translateY(8px);transition:opacity .22s,transform .22s;pointer-events:none}",
    "#" + PREVIEW_ID + ".show{opacity:1;transform:translateY(0)}",
    "#" + PREVIEW_ID + " img{display:block;width:120px;height:90px;object-fit:cover;border-radius:8px}",
    "#" + PREVIEW_ID + " span{display:block;font-size:calc(11.5px * var(--mz-fs,1));color:#7b8a68;text-align:center;margin-top:6px}"
  ].join("");

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function onDetectPage() {
    return (location.hash || "").indexOf("#/detect") === 0;
  }

  function toast(msg, isErr) {
    if (!document.body) return;
    injectStyle();
    var t = document.getElementById(TOAST_ID);
    if (!t) {
      t = document.createElement("div");
      t.id = TOAST_ID;
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = (isErr ? "err " : "") + "show";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = isErr ? "err" : ""; }, 3000);
  }

  function preview(file) {
    if (!document.body) return;
    injectStyle();
    var box = document.getElementById(PREVIEW_ID);
    if (!box) {
      box = document.createElement("div");
      box.id = PREVIEW_ID;
      document.body.appendChild(box);
    }
    try {
      var url = URL.createObjectURL(file);
      box.innerHTML = '<img alt="粘贴预览"><span>待识别</span>';
      box.querySelector("img").src = url;
      box.className = "show";
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 8000);
      setTimeout(function () { box.className = ""; }, 6000);
    } catch (e) { /* 静默 */ }
  }

  function hidePreview() {
    var box = document.getElementById(PREVIEW_ID);
    if (box) box.className = "";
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
      if (!onDetectPage()) return;             /* 仅检测页生效 */
      var r = pick(e);
      if (r.image) {
        preview(r.image);
        toast("已粘贴图片，开始识别…");
      } else if (r.hasFile) {
        toast("暂不支持该类型，请粘贴图片", true);
      }
    } catch (err) { /* 静默 */ }
  }

  function describe(data) {
    var dets = (data && data.detections) || [];
    var count = (data && data.lesion_count != null) ? data.lesion_count : dets.length;
    if (!dets.length) return "识别完成：未检出病灶区域";
    var names = [];
    for (var i = 0; i < dets.length && i < 3; i++) {
      var d = dets[i] || {};
      names.push(d.class_cn || d.disease_type || d.class_name || "未知");
    }
    var more = dets.length > 3 ? " 等" : "";
    return "识别完成：" + names.join("、") + more + " · 病灶 " + count + " 处";
  }

  function start() {
    injectStyle();
    window.addEventListener("paste", onPaste, true);   /* capture 阶段只读侦测，不阻断宿主监听 */
    subscribeBus();
  }

  function subscribeBus() {
    function handler(status, data) {
      try {
        if (!onDetectPage()) return;
        if (data) { hidePreview(); toast(describe(data)); }
        else if (status >= 400) { hidePreview(); toast("识别失败（HTTP " + status + "），请重试或换一张清晰照片", true); }
      } catch (e) { /* 静默 */ }
    }
    if (window.__MZ_DETECT_BUS__) { window.__MZ_DETECT_BUS__.subscribe(handler); return; }
    var tries = 0;
    var iv = setInterval(function () {
      if (window.__MZ_DETECT_BUS__) {
        clearInterval(iv);
        try { window.__MZ_DETECT_BUS__.subscribe(handler); } catch (e) { /* 静默 */ }
      } else if (++tries > 20) {
        clearInterval(iv);   /* 总线始终未出现（脚本被移除）：放弃订阅，粘贴监听仍在 */
      }
    }, 200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
