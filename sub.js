/* Phonic Void · 子页交互（无依赖）
   ------------------------------------------------------------------
   子页沿用主站的 styles.css 与 script.js（页眉滚动态、进度发丝、
   黑洞几何与指针视差、版本号同步、BGM 开关都在那边完成）。
   这里只补三件主站场景栈才有的东西：

   1. .void-veil 的进度：首屏让黑洞露出来，往下滚把底片压暗，
      正文退回主站那种深底；
   2. 底部 Dock 的滚动高亮 —— 主站的 spy 由场景推进写入，
      子页是普通文档流，得自己按滚动位置判断；
   3. Dock 的白胶囊：位置照样量出来写进 --pill-*，CSS 负责推过去。
   ------------------------------------------------------------------ */
(function () {
  "use strict";

  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var veil = document.querySelector(".void-veil");
  var dock = document.querySelector(".dock");
  var buttons = dock ? [].slice.call(dock.querySelectorAll("[data-target]")) : [];
  var targets = buttons.map(function (b) { return document.getElementById(b.getAttribute("data-target")); });

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* ---------- 1. 罩层进度 ---------- */
  /* 以「一屏」为单位换算，和首屏高度解耦：滚过半屏开始压，
     滚到 1.15 屏基本压到底，之后一直保持 */
  function paintVeil() {
    if (!veil) return;
    var vh = Math.max(1, window.innerHeight);
    var y = window.scrollY || window.pageYOffset || 0;
    var p = clamp((y - vh * 0.35) / (vh * 0.62), 0, 1);
    veil.style.setProperty("--veil", (p * 0.985).toFixed(3));
  }

  /* ---------- 2. 当前区块 ---------- */
  var idx = -1;
  function spy() {
    if (!targets.length) return;
    var line = (window.scrollY || 0) + window.innerHeight * 0.42;
    var i = 0, pick = -1;
    for (i = 0; i < targets.length; i++) {
      var el = targets[i];
      if (!el) continue;
      var top = el.getBoundingClientRect().top + (window.scrollY || 0);
      if (top <= line) pick = i;
    }
    /* 已经到页面底部：最后一项（下载）一定是当前所在的段落 */
    var maxY = document.documentElement.scrollHeight - window.innerHeight;
    if (maxY > 0 && (window.scrollY || 0) >= maxY - 2) pick = targets.length - 1;
    if (pick !== idx) {
      idx = pick;
      for (i = 0; i < buttons.length; i++) {
        buttons[i].classList.toggle("is-active", i === pick);
        if (i === pick) buttons[i].setAttribute("aria-current", "true");
        else buttons[i].removeAttribute("aria-current");
      }
      syncPill();
    }
  }

  /* ---------- 3. 白胶囊 ---------- */
  var pillReady = false;
  function syncPill() {
    if (!dock) return;
    var on = dock.querySelector("[data-target].is-active");
    if (!on) { dock.classList.remove("has-pill"); return; }
    var db = dock.getBoundingClientRect(), bb = on.getBoundingClientRect();
    if (!bb.width) return;
    dock.style.setProperty("--pill-x", (bb.left - db.left).toFixed(1) + "px");
    dock.style.setProperty("--pill-y", (bb.top - db.top).toFixed(1) + "px");
    dock.style.setProperty("--pill-w", bb.width.toFixed(1) + "px");
    dock.style.setProperty("--pill-h", bb.height.toFixed(1) + "px");
    dock.classList.add("has-pill");
    if (!pillReady) {
      pillReady = true;
      /* 第一帧之后再开过渡，免得胶囊从左边飞进来 */
      requestAnimationFrame(function () { dock.classList.add("pill-anim"); });
    }
  }

  /* ---------- 4. 点击 Dock ---------- */
  for (var k = 0; k < buttons.length; k++) {
    (function (btn, i) {
      btn.addEventListener("click", function () {
        var el = targets[i];
        if (!el) return;
        el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      });
    })(buttons[k], k);
  }

  /* ---------- 5. 帧合并 ---------- */
  var raf = 0;
  function flush() {
    raf = 0;
    paintVeil();
    spy();
  }
  function onScroll() {
    if (raf) return;
    raf = requestAnimationFrame(flush);
  }

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", function () {
    paintVeil();
    syncPill();
  }, { passive: true });

  paintVeil();
  spy();
  /* 字体到位后 Dock 宽度会变，胶囊要重量一次 */
  if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
    document.fonts.ready.then(syncPill);
  }
  window.addEventListener("load", function () { paintVeil(); spy(); syncPill(); });
})();
