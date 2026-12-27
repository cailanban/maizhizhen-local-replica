(function () {
  "use strict";
  if (window.__MZKBX_V2__) return;
  window.__MZKBX_V2__ = true;

  var PER_ROW = 9999;
  var DEN_KEY = "mz_kbx_density";
  var KIND_ORDER = ["病害", "虫害"];
  var SEV_ORDER = ["lv-high", "lv-mid", "lv-low", "lv-normal"];
  var SEV_LABEL = {
    "lv-high": "危害高级",
    "lv-mid": "危害中级",
    "lv-low": "危害低级",
    "lv-normal": "健康无危害"
  };

  var expanded = {};
  var box = null;
  var lastSig = "";
  var timer = null;
  var building = false;

  function txt(el) { return el ? (el.textContent || "").trim() : ""; }

  function nameOf(card) { return txt(card.querySelector(".kb-card-name")); }
  function kindOf(card) {
    return txt(card.querySelector(".kb-card-kind")) || "病害";
  }
  function sevOf(card) {
    for (var i = 0; i < SEV_ORDER.length; i++) {
      if (card.classList.contains(SEV_ORDER[i])) return SEV_ORDER[i];
    }
    return "lv-low";
  }

  function sourceCards(grid) {
    return [].slice.call(grid.querySelectorAll(":scope > .kb-card"));
  }

  function signature(cards) {
    var parts = [];
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      parts.push(nameOf(c) + "\u0001" + kindOf(c) + "\u0001" + sevOf(c));
    }
    return parts.join("\u0002");
  }

  function readDensity() {
    try { return localStorage.getItem(DEN_KEY) === "1" ? 1 : 0; } catch (e) { return 0; }
  }
  function saveDensity(d) {
    try { localStorage.setItem(DEN_KEY, d ? "1" : "0"); } catch (e) { /* 忽略 */ }
  }
  function applyDensity() {
    if (!box) return;
    var d = readDensity();
    box.classList.toggle("mz-kbx-dense", !!d);
    var btns = box.querySelectorAll(".mz-kbx-density button");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("is-active", (btns[i].getAttribute("data-den") === "1") === !!d);
    }
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; safeBuild(); }, 80);
  }

  function safeBuild() {
    if (building) return;
    building = true;
    try { build(); } catch (e) { /* 静默兜底 */ }
    building = false;
  }

  function cleanup() {
    if (box && box.parentNode) box.parentNode.removeChild(box);
    box = null;
    lastSig = "";
    var l = document.querySelector(".kb-list.mz-kbx-on");
    if (l) l.classList.remove("mz-kbx-on");
  }

  function applyExpand() {
    if (!box) return;
    var secs = box.querySelectorAll(".mz-kbx-sec");
    for (var i = 0; i < secs.length; i++) {
      var sec = secs[i];
      var key = sec.getAttribute("data-key") || "";
      var open = !!expanded[key];
      var items = sec.querySelectorAll(".mz-kbx-grid > .kb-card");
      for (var j = 0; j < items.length; j++) {
        if (j < PER_ROW) { items[j].classList.remove("mz-kbx-hide"); continue; }
        if (open) items[j].classList.remove("mz-kbx-hide");
        else items[j].classList.add("mz-kbx-hide");
      }
      var btn = sec.querySelector(".mz-kbx-toggle");
      if (btn) {
        var rest = items.length - PER_ROW;
        if (rest > 0) {
          btn.textContent = open ? "收起 ▲" : "展开剩余 " + rest + " 条 ▼";
          if (open) btn.setAttribute("data-open", "1");
          else btn.removeAttribute("data-open");
        }
      }
    }
  }

  function buildToolbar() {
    var bar = document.createElement("div");
    bar.className = "mz-kbx-toolbar";
    bar.innerHTML =
      '<span class="mz-kbx-toolbar-title">分组视图</span>' +
      '<span class="mz-kbx-legend">' +
        '<i class="mz-kbx-dot lv-high"></i>危害高级' +
        '<i class="mz-kbx-dot lv-mid"></i>危害中级' +
        '<i class="mz-kbx-dot lv-low"></i>危害低级' +
      '</span>' +
      '<span class="mz-kbx-density">' +
        '<button type="button" data-den="0" tabindex="0">舒适</button>' +
        '<button type="button" data-den="1" tabindex="0">紧凑</button>' +
      '</span>';
    return bar;
  }

  function build() {
    var list = document.querySelector(".kb-list");
    if (!list) { cleanup(); return; }
    var grid = list.querySelector(".kb-grid");
    if (!grid) { cleanup(); return; }
    var cards = sourceCards(grid);
    if (!cards.length) { cleanup(); return; }

    var sig = signature(cards);
    if (box && box.parentNode === list && document.contains(box) && sig === lastSig) {
      applyExpand();
      return;
    }

    var groups = {};
    var kindSeq = [];
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      var k = kindOf(c), s = sevOf(c);
      if (!groups[k]) { groups[k] = {}; kindSeq.push(k); }
      if (!groups[k][s]) groups[k][s] = [];
      groups[k][s].push(c);
    }
    kindSeq.sort(function (a, b) {
      var ia = KIND_ORDER.indexOf(a), ib = KIND_ORDER.indexOf(b);
      if (ia < 0 && ib < 0) return a < b ? -1 : 1;
      if (ia < 0) return 1;
      if (ib < 0) return -1;
      return ia - ib;
    });

    if (box && box.parentNode) box.parentNode.removeChild(box);
    box = document.createElement("div");
    box.className = "mz-kbx";
    box.addEventListener("click", onBoxClick, false);
    box.appendChild(buildToolbar());

    kindSeq.forEach(function (k) {
      var sevs = Object.keys(groups[k]).sort(function (a, b) {
        return SEV_ORDER.indexOf(a) - SEV_ORDER.indexOf(b);
      });
      var total = sevs.reduce(function (n, s) { return n + groups[k][s].length; }, 0);

      var kwrap = document.createElement("section");
      kwrap.className = "mz-kbx-kindwrap";
      var khead = document.createElement("div");
      khead.className = "mz-kbx-kind";
      khead.innerHTML = '<span class="mz-kbx-kind-bar"></span>' +
        '<span class="mz-kbx-kind-title"></span>' +
        '<span class="mz-kbx-kind-count"></span>';
      khead.querySelector(".mz-kbx-kind-title").textContent = k;
      khead.querySelector(".mz-kbx-kind-count").textContent = "共 " + total + " 条";
      kwrap.appendChild(khead);

      sevs.forEach(function (s) {
        var arr = groups[k][s];
        var key = k + "|" + s;

        var sec = document.createElement("div");
        sec.className = "mz-kbx-sec";
        sec.setAttribute("data-key", key);

        var head = document.createElement("div");
        head.className = "mz-kbx-sec-head";
        var dot = document.createElement("span");
        dot.className = "mz-kbx-dot " + s;
        var title = document.createElement("span");
        title.className = "mz-kbx-sec-title";
        title.textContent = SEV_LABEL[s] || s;
        var count = document.createElement("span");
        count.className = "mz-kbx-sec-count";
        count.textContent = arr.length + " 条";
        head.appendChild(dot);
        head.appendChild(title);
        head.appendChild(count);

        var g = document.createElement("div");
        g.className = "mz-kbx-grid";
        for (var n = 0; n < arr.length; n++) {
          var clone = arr[n].cloneNode(true);
          clone.classList.add("mz-kbx-item");
          clone.setAttribute("data-mz-name", nameOf(arr[n]));
          if (n >= PER_ROW) clone.classList.add("mz-kbx-hide");
          g.appendChild(clone);
        }

        if (arr.length > PER_ROW) {
          var btn = document.createElement("span");
          btn.className = "mz-kbx-toggle";
          btn.setAttribute("data-key", key);
          btn.setAttribute("role", "button");
          btn.setAttribute("tabindex", "0");
          btn.textContent = "展开剩余 " + (arr.length - PER_ROW) + " 条 ▼";
          head.appendChild(btn);
        }
        sec.appendChild(head);
        sec.appendChild(g);
        kwrap.appendChild(sec);
      });
      box.appendChild(kwrap);
    });

    list.classList.add("mz-kbx-on");
    list.appendChild(box);
    lastSig = sig;
    applyDensity();
    applyExpand();
  }

  function toggleSection(btn) {
    var key = btn.getAttribute("data-key") || "";
    expanded[key] = !expanded[key];
    applyExpand();
  }

  function onBoxClick(ev) {
    var t = ev.target;
    var dens = t.closest ? t.closest(".mz-kbx-density button") : null;
    if (dens && box && box.contains(dens)) {
      ev.preventDefault();
      ev.stopPropagation();
      saveDensity(dens.getAttribute("data-den") === "1" ? 1 : 0);
      applyDensity();
      return;
    }
    var tg = t.closest ? t.closest(".mz-kbx-toggle") : null;
    if (tg && box && box.contains(tg)) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleSection(tg);
      return;
    }
    var card = t.closest ? t.closest(".kb-card") : null;
    if (!card || !box || !box.contains(card)) return;
    var name = card.getAttribute("data-mz-name");
    var all = document.querySelectorAll(".kb-grid > .kb-card");
    for (var i = 0; i < all.length; i++) {
      if (nameOf(all[i]) === name) { all[i].click(); return; }
    }
  }

  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var t = ev.target;
    if (t && t.classList && t.classList.contains("mz-kbx-toggle")) {
      ev.preventDefault();
      toggleSection(t);
    }
  }, true);

  var mo = new MutationObserver(function (muts) {
    if (building) return;
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (box && (m.target === box || box.contains(m.target))) continue;
      schedule();
      return;
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });

  setInterval(safeBuild, 1500);
  schedule();
})();
