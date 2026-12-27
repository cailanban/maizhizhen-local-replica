(function () {
  "use strict";
  if (!("speechSynthesis" in window)) return;
  var SVG_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
  var SVG_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>';
  var MAX_LEN = 800;

  function toast(msg) {
    var t = document.createElement("div");
    t.className = "mz-voice-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    requestAnimationFrame(function () { t.classList.add("show"); });
    setTimeout(function () { t.classList.remove("show"); setTimeout(function () { t.remove(); }, 350); }, 2600);
  }

  function lastAiBubble() {
    var list = document.querySelectorAll(".mz-msg.is-ai .mz-bubble");
    return list.length ? list[list.length - 1] : null;
  }

  function resetBtn(btn) {
    btn.classList.remove("is-speaking");
    btn.innerHTML = SVG_ON;
    btn.title = "语音输出：点击朗读，再次点击停止";
  }

  function speak(text, btn) {
    try { speechSynthesis.cancel(); } catch (e) {}
    var u = new SpeechSynthesisUtterance(String(text).slice(0, MAX_LEN));
    u.lang = "zh-CN"; u.rate = 1.05; u.pitch = 1;
    var vs = speechSynthesis.getVoices();
    var v = null;
    for (var i = 0; i < vs.length; i++) {
      if (/zh[-_]CN/i.test(vs[i].lang)) { v = vs[i]; break; }
    }
    if (!v) { for (var j = 0; j < vs.length; j++) { if (/^zh/i.test(vs[j].lang)) { v = vs[j]; break; } } }
    if (v) u.voice = v;
    u.onstart = function () {
      btn.classList.add("is-speaking");
      btn.innerHTML = SVG_OFF;
      btn.title = "正在朗读，点击停止";
    };
    u.onend = function () { resetBtn(btn); };
    u.onerror = function (ev) {
      resetBtn(btn);
      var code = ev && ev.error ? ev.error : "";
      if (code === "not-allowed" || code === "synthesis-not-allowed") {
        toast("浏览器阻止了语音朗读，请在设置中允许后重试");
      } else if (code === "voice-unavailable" || code === "synthesis-failed" || code === "language-unavailable") {
        toast("当前环境没有可用的中文语音，建议使用桌面版 Chrome / Edge 浏览器");
      } else {
        toast("语音朗读失败，请重试");
      }
    };
    speechSynthesis.speak(u);
  }

  function inject(host) {
    if (host.__mzTts) return;
    if (host.querySelector(".mz-tts-btn")) { host.__mzTts = true; return; }
    if (host.classList.contains("el-select__wrapper")) { host.__mzTts = true; return; }
    var el = host.querySelector("textarea") || host.querySelector('input:not([type=hidden])');
    if (!el) return;
    host.__mzTts = true;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mz-tts-btn";
    btn.setAttribute("aria-label", "语音输出");
    btn.innerHTML = SVG_ON;
    btn.title = "语音输出：点击朗读，再次点击停止";
    btn.addEventListener("mousedown", function (e) { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener("click", function (e) {
      e.preventDefault(); e.stopPropagation();
      if (btn.classList.contains("is-speaking")) { try { speechSynthesis.cancel(); } catch (err) {} resetBtn(btn); return; }
      var text = (el.value || "").trim();
      var src = "输入内容";
      if (!text) {
        var ai = lastAiBubble();
        if (ai && ai.textContent.trim()) { text = ai.textContent.trim(); src = "最近一条 AI 回复"; }
      }
      if (!text) { toast("暂无可朗读的内容"); return; }
      toast("正在朗读" + src + "（点击喇叭可停止）");
      speak(text, btn);
    });
    var anchor = host.querySelector(".mz-voice-btn");
    if (anchor && anchor.parentNode === host) host.insertBefore(btn, anchor.nextSibling);
    else host.appendChild(btn);
  }

  function scan() {
    var hosts = document.querySelectorAll(".mz-voice-host");
    for (var i = 0; i < hosts.length; i++) inject(hosts[i]);
  }
  var pending = false;
  var mo = new MutationObserver(function () {
    if (pending) return;
    pending = true;
    setTimeout(function () { pending = false; scan(); }, 0);
  });
  setInterval(scan, 1200);

  window.__mzTtsLoaded=true;function begin() {
    mo.observe(document.body, { childList: true, subtree: true });
    var hosts = document.querySelectorAll(".mz-voice-host");
    for (var i = 0; i < hosts.length; i++) inject(hosts[i]);
    speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = function () { speechSynthesis.getVoices(); };
  }

  if (document.body) begin();
  else document.addEventListener("DOMContentLoaded", begin);

  window.addEventListener("hashchange", function () { try { speechSynthesis.cancel(); } catch (e) {} });
  window.addEventListener("beforeunload", function () { try { speechSynthesis.cancel(); } catch (e) {} });
})();
