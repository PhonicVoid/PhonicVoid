/* ================= v56 · TIDAL / 潮汐 =================
   首屏 → 作品页的滚动过渡。不再有镜头、不再有黑盘、不再有全黑换页。

   整页被当成落进黑洞的物质：
   - 首屏的文字、胶囊、按钮被潮汐拉成细条，沿螺旋轨道收进视界；
   - 作品页的标题与三张卡片在洞口先凝结成一小团，等首屏被吃干净，
     再沿反螺旋吐出来、展开成完整页面；
   - 换页发生在「旧页最后一笔进洞、新页第一笔出洞」的同一个点，
     视线始终在黑洞上，没有被一块黑幕盖住。

   驱动仍然只有滚动量：滚多少走多少，停手停在半路，反向滚原路退回。

   v57 回滚单独一套：作品页是一块实底幕布，往上滚时整块往下落，
   把已经立回原位的首屏逐段揭开。不再把吸入曲线倒着播 ——
   反着吸会把标题拧成一团，而且 p>.5 那半程首屏是全隐的，
   中段会露一大块只剩洞的空屏。回滚时长也压到 0.62s，滚一下就走。
   ================================================================ */
(function () {
  "use strict";

  var canvas = document.getElementById("tidal-field");
  if (!canvas) return;
  var ctx = canvas.getContext("2d");
  if (!ctx) return;
  var mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (mq.matches) return;

  var root = document.documentElement;
  var veilEl = document.querySelector(".void-veil");
  var heroScene = document.querySelector(".scene--hero");
  var heroBody = heroScene ? heroScene.querySelector(".scene-body") : null;
  var heroTitle = document.querySelector(".hero-slogan");
  var worksScene = document.querySelector(".scene--work");
  var worksFoot = document.querySelector(".works-foot");
  var faqScene = document.querySelector(".scene--faq");
  var footerScene = document.querySelector(".scene--footer");
  /* 回滚幕布的「裙边」：作品页只有一屏高，滚深了再回滚时它上面会让出
     一段文档区，后面的 FAQ 会从幕布上方露出来、和 fixed 的首屏叠字。
     这是一块跟着幕布上沿走的黑底，盖住首屏以下的正文，只让幕布上沿
     以上的首屏露出来。 */
  var skirt = document.createElement("div");
  skirt.className = "return-skirt";
  skirt.setAttribute("aria-hidden", "true");
  /* 必须挂进 main：main 自成层叠上下文，挂到 .void-stage 上会盖住作品页 */
  (document.querySelector(".void-stage main") ||
    document.querySelector(".void-stage") || document.body).appendChild(skirt);

  var W = 1, H = 1, DPR = 1;
  var p = 0, target = 0, state = "idle";   /* idle | free | running | done */
  var active = false, raf = 0, last = 0;
  var FLIP_MS = 1900;
  var RETURN_MS = 620;                     /* 回滚：一滚就走完，不再陪着进场的 1.9s */
  var returning = false;                   /* 这一次 flip 是不是「回首页」 */
  var returnFrom = 0;                      /* 回滚起手时作品页离视口顶多远（滚深了就多落一段） */
  var flip = null;
  var lastHeroQ = -1;                      /* 上一帧写过的字形进度，避免末段重复写 17 个元素 */
  var hole = { x: 0, y: 0, r: 0 };

  var heroGlyphs = [];   /* 标题逐字 */
  var heroGroups = [];   /* 胶囊 / 说明 / 按钮 / 信任行 */
  var worksCards = [];   /* 三张作品卡 */
  var worksHead = null;  /* 作品页标题块 */
  var parts = [];

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function sstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function easeOut(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function yNow() { return window.scrollY || window.pageYOffset || 0; }

  function readHole() {
    var cs = getComputedStyle(root);
    var x = parseFloat(cs.getPropertyValue("--hx"));
    var y = parseFloat(cs.getPropertyValue("--hy"));
    var r = parseFloat(cs.getPropertyValue("--hr"));
    hole.x = isFinite(x) && x > 0 ? x : W * 0.5;
    hole.y = isFinite(y) && y > 0 ? y : H * 0.205;
    hole.r = isFinite(r) && r > 8 ? r : Math.min(W, H) * 0.098;
  }

  /* ---------- 初始测量：所有元素都在原位时量一次 ---------- */
  function measureTargets() {
    heroGlyphs = [];
    var title = document.querySelector(".hero-slogan");
    if (title) {
      var gs = title.querySelectorAll(".gl");
      for (var i = 0; i < gs.length; i++) {
        var gr = gs[i].getBoundingClientRect();
        if (gr.width < 0.5) continue;
        heroGlyphs.push({
          el: gs[i],
          x: gr.left + gr.width / 2,
          y: gr.top + gr.height / 2,
          w: gr.width,
          h: gr.height
        });
      }
    }
    heroGroups = [];
    [".hero-pill", ".hero-desc", ".hero-actions", ".hero-trust"].forEach(function (sel, idx) {
      var el = document.querySelector(sel);
      if (!el) return;
      var r = el.getBoundingClientRect();
      heroGroups.push({
        el: el, x: r.left + r.width / 2, y: r.top + r.height / 2,
        w: r.width, h: r.height, delay: [0.02, 0.32, 0.36, 0.40][idx] || 0
      });
    });

    worksCards = [];
    var cards = document.querySelectorAll(".work-card");
    var scroll = yNow();
    for (var c = 0; c < cards.length; c++) {
      var cr = cards[c].getBoundingClientRect();
      var docTop = cr.top + scroll;
      worksCards.push({
        el: cards[c],
        x: cr.left + cr.width / 2,
        y: docTop - H + cr.height / 2,
        w: cr.width, h: cr.height, index: c
      });
    }
    worksHead = null;
    var wh = document.querySelector(".works-head");
    if (wh) {
      var whr = wh.getBoundingClientRect();
      worksHead = {
        el: wh,
        x: whr.left + whr.width / 2,
        y: whr.top + scroll - H + whr.height / 2,
        w: whr.width, h: whr.height
      };
    }
  }

  function resize() {
    W = Math.max(320, root.clientWidth || window.innerWidth);
    H = Math.max(320, window.innerHeight || root.clientHeight);
    /* 潮汐画布只画环与尘埃，1x 已经够锐；2.5K/1.5x 上按 1.5 倍铺 400 万像素，
       首帧光栅要 300ms+，过场直接掉到个位数帧率 */
    DPR = Math.min(window.devicePixelRatio || 1, 1);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    readHole();
    if (state !== "running") measureTargets();
    if (active) { apply(p); draw(p); }
  }

  /* ---------- 页面状态 ---------- */
  function syncIdle() {
    if (state === "running") return;
    var y = yNow();
    if (y <= 1) state = "idle";
    else if (y >= H * 0.98) state = "done";
    else state = "free";
    if (state !== "free") {
      p = target = state === "done" ? 1 : 0;
      applyStatic();
      /* 作品页之后（答疑 / 页脚）洞要退场：否则那一整颗黑洞会浮在
         页脚的大字标题上，像贴纸。按滚动位置给 veil，0 在作品页，
         0.4 屏之后全黑；仍由 opening 这层写，避免和旧 renderFree 抢同一个属性 */
      if (state === "done") {
        var deep = clamp((y / H - 1.08) / 0.40, 0, 1);
        if (deep > 0) setVeil(deep * 0.985);
      }
    }
  }

  function setPage(isWorks) {
    var y = isWorks ? H : 0;
    if (Math.abs(yNow() - y) > 1) window.scrollTo(0, y);
  }

  function setActive(on) {
    if (on === active) return;
    active = on;
    window.__TIDAL_ACTIVE = on;
    canvas.style.opacity = on ? "1" : "0";
    root.classList.toggle("tidal-active", on);
    if (!on) {
      ctx.clearRect(0, 0, W, H);
      root.style.setProperty("--tmask", "0");
      applyStatic();
    }
  }

  /* script.js 的旧退场会给标题写死内联 opacity/去渐变（离开首屏时变灰）。
     回滚时首屏要立回原样，这层旧样式必须擦掉，否则幕布揭开的是灰标题。 */
  function clearTitleAway() {
    if (!heroTitle) return;
    if (heroTitle.style.opacity !== "") heroTitle.style.opacity = "";
    if (heroTitle.style.transform !== "") heroTitle.style.transform = "";
    if (heroTitle.style.backgroundImage !== "") heroTitle.style.backgroundImage = "";
    if (heroTitle.style.backgroundClip !== "") heroTitle.style.backgroundClip = "";
    if (heroTitle.style.webkitBackgroundClip !== "") heroTitle.style.webkitBackgroundClip = "";
  }

  /* ---------- 静态复位 / 落位 ---------- */
  function resetHero() {
    for (var i = 0; i < heroGlyphs.length; i++) {
      var g = heroGlyphs[i].el;
      g.style.transform = "";
      g.style.opacity = "";
      g.style.filter = "";
    }
    for (var j = 0; j < heroGroups.length; j++) {
      var el = heroGroups[j].el;
      el.style.transform = "";
      el.style.opacity = "";
      el.style.filter = "";
    }
    if (heroScene) heroScene.style.visibility = "";
    if (heroBody) {
      heroBody.style.transform = "";
      heroBody.style.opacity = "";
      heroBody.style.pointerEvents = "";
      heroBody.style.maskImage = "";
      heroBody.style.webkitMaskImage = "";
    }
    clearTitleAway();
    lastHeroQ = -1;
    root.style.setProperty("--tmask", "0");
  }

  function resetWorks() {
    for (var i = 0; i < worksCards.length; i++) {
      var el = worksCards[i].el;
      el.style.transform = "";
      el.style.opacity = "";
      el.style.filter = "";
    }
    if (worksHead) {
      worksHead.el.style.transform = "";
      worksHead.el.style.opacity = "";
      worksHead.el.style.filter = "";
    }
    if (worksFoot) worksFoot.style.opacity = "";
    if (faqScene) faqScene.style.opacity = "";
    if (footerScene) footerScene.style.opacity = "";
  }

  function setVeil(v) {
    var s = v.toFixed(3);
    /* 旧自由滚动每帧也会写 --veil，不能用自己的缓存跳过写入。
       inline opacity 直接压掉旧层，避免它在作品页上再盖一层黑。 */
    if (veilEl) {
      veilEl.style.setProperty("--veil", s);
      veilEl.style.opacity = s;
    }
    root.style.setProperty("--veil", s);
    ["--eat", "--feed", "--shut", "--sear", "--swallow"].forEach(function (k) {
      root.style.setProperty(k, "0");
    });
  }

  function applyStatic() {
    if (state === "idle") {
      resetHero(); resetWorks(); setVeil(0);
    } else if (state === "done") {
      resetWorks();
      for (var i = 0; i < heroGlyphs.length; i++) {
        var g = heroGlyphs[i].el;
        g.style.transform = "";
        g.style.opacity = "0";
        g.style.filter = "";
      }
      for (var j = 0; j < heroGroups.length; j++) {
        var el = heroGroups[j].el;
        el.style.transform = "";
        el.style.opacity = "0";
        el.style.filter = "";
      }
      if (heroScene) heroScene.style.visibility = "hidden";
      /* 落位后洞要留在作品页后面当背景（v56 的设计），不能再压一层 veil：
         以前这里写 1，从「看看作品」CTA 直接落页时（没有后续 scroll 事件
         把 veil 重新归零），洞会被整片黑罩住 —— 同一页，滚轮进来有洞，
         点按钮进来没有。这里统一成 0，两条路径一致 */
      setVeil(0);
    }
  }

  /* ---------- 输入 ---------- */
  /* 一次滚动手势 = 一次落页：滚轮/触控只负责「触发」，p 由 tick 走完。
     以前 p 跟着滚轮量走，一格滚轮只到 15%，要滚好几下才到作品；
     现在滚一下就开始完整过渡，反向滚一下回首页。 */
  /* 一次手势后 p 从当前位置缓动到目标页；中途反向就从当前 p 折返。 */
  function startFlip(to) {
    var from = p;
    target = to;
    /* 只有「作品页已经落位、往上滚」才走新的幕布回滚。
       进场半途上滚是折返：p 还没到作品页，首屏正被吸到一半，
       这里如果也把首屏瞬间立正，上半屏会跳一下 —— 折返仍走旧的反放曲线。 */
    returning = to < 0.5 && from > 0.9;
    if (skirt) skirt.style.display = returning ? "block" : "none";
    /* 折返回作品页时把正文放回来；回滚要等幕布压成实底后再藏（见 applyReturn） */
    if (!returning) root.classList.remove("tidal-return");
    if (returning) {
      /* 回滚开演前先把首屏立回原位：它要当幕布后面的那一页。
         首屏本体先按住不显示（作品页还没压成实底，提前露会透字），
         applyReturn 里等实底铺满再把整块交出来。 */
      /* 记下作品页此刻在视口里的位置：用户往下拖了 300px 才滚回来时，
         幕布要多落这 300px 才能真正退出屏幕，不然会停在半空再切页。 */
      returnFrom = worksScene ? worksScene.getBoundingClientRect().top : 0;
      if (skirt) skirt.style.top = returnFrom.toFixed(2) + "px";
      resetHero();
      resetWorks();
      if (heroBody) heroBody.style.opacity = "0";
      if (heroScene) heroScene.style.visibility = "visible";
      root.style.setProperty("--tmask", "0");
      root.style.setProperty("--works-bg", "0");
    }
    if (Math.abs(to - from) < 0.0005) {
      flip = null;
      p = to;
      if (!raf) { last = 0; raf = requestAnimationFrame(tick); }
      return;
    }
    flip = {
      from: from,
      to: to,
      start: performance.now(),
      /* 回滚走自己的时长，且不按整段行程等比拉长：从作品页退回永远是
         一次干脆的落页，不是一条慢慢倒放的入场曲线 */
      dur: (returning ? RETURN_MS : FLIP_MS) *
        Math.max(returning ? 0.62 : 0.35, Math.abs(to - from))
    };
    last = 0;
    if (!raf) raf = requestAnimationFrame(tick);
  }

  var pendingFlow = 0;
  var upIntentAt = 0;   /* 最近一次「往上滚」的手势时间，给 scroll 兜底用 */
  function flow(px, immediate) {
    if (state === "running") {
      if (px > 0) {
        if (target !== 1) startFlip(1);
      } else if (px < 0) {
        if (target !== 0) startFlip(0);
      }
      return true;
    }
    var y = yNow();
    if (state === "done" && px < 0) upIntentAt = performance.now();
    if (state === "idle" && y <= 1) {
      if (px > 0) {
        pendingFlow += px;
        if (!immediate && pendingFlow < 12) return true;
        pendingFlow = 0;
        state = "running"; p = 0;
        returning = false;
        /* 先把作品页摆到屏幕下方（p=0 的初始态），再跳到它的滚动位：
           反过来的话，scrollTo 那一帧作品页还停在原位，会闪一整屏作品 */
        apply(0);
        setActive(true); setPage(true);
        startFlip(1);
        return true;
      }
      pendingFlow = 0;
      return false;
    }
    /* 作品页只挡一屏：只要它还占着大半个视口（滚深不超过 1.55 屏），
       往上滚一格就回首页。以前卡在 1.08 屏，稍微往下拖一点就得先滚回顶、
       再补一格才动 —— 手感上就是「没有一滚就回」。 */
    if (state === "done" && y >= H * 0.85 && y <= H * 1.55) {
      if (px < 0) {
        pendingFlow += px;
        if (!immediate && pendingFlow > -12) return true;
        pendingFlow = 0;
        upIntentAt = 0;
        state = "running"; p = 1;
        /* 不把滚动位强行拉回作品页顶：用户多滚了 200px，就先让幕布
           从这 200px 的位置接着往下落，画面不会先「啪」地跳回顶部 */
        setActive(true);
        startFlip(0);
        return true;
      }
      pendingFlow = 0;
      return false;
    }
    pendingFlow = 0;
    return false;
  }

  window.addEventListener("wheel", function (ev) {
    if (mq.matches) return;
    var d = ev.deltaY;
    if (ev.deltaMode === 1) d *= 16;
    else if (ev.deltaMode === 2) d *= H;
    if (!d) return;
    if (flow(d) && ev.cancelable) ev.preventDefault();
  }, { passive: false });

  var touchY = null;
  window.addEventListener("touchstart", function (ev) {
    touchY = ev.touches && ev.touches[0] ? ev.touches[0].clientY : null;
  }, { passive: true });
  window.addEventListener("touchmove", function (ev) {
    if (touchY == null || !ev.touches || !ev.touches[0]) return;
    var ny = ev.touches[0].clientY;
    var dy = touchY - ny;
    touchY = ny;
    if (state !== "running" && Math.abs(dy) <= 8) return;
    if (flow(dy * 1.35) && ev.cancelable) ev.preventDefault();
  }, { passive: false });

  window.addEventListener("keydown", function (ev) {
    if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var t = ev.target;
    if (t && t.closest && t.closest("input,textarea,select,option")) return;
    if (t && t.closest && t.closest("a,button,summary,label") &&
        ev.key !== "Home" && ev.key !== "End") return;
    var downKey = ev.key === "ArrowDown" || ev.key === "PageDown" ||
      (ev.key === " " && !ev.shiftKey);
    var upKey = ev.key === "ArrowUp" || ev.key === "PageUp" ||
      (ev.key === " " && ev.shiftKey);
    var home = ev.key === "Home", end = ev.key === "End";
    if (!downKey && !upKey && !home && !end) return;

    if (state === "running") {
      ev.preventDefault();
      if (home || upKey) { if (target !== 0) startFlip(0); }
      else if (end || downKey) { if (target !== 1) startFlip(1); }
      return;
    }
    var y = yNow();
    if (state === "idle" && y <= 1 && (downKey || end)) {
      ev.preventDefault();
      if (end) { finish(1); return; }
      flow(1, true);
      return;
    }
    if (state === "done" && y >= H * 0.85 && y <= H * 1.55 && (upKey || home)) {
      ev.preventDefault();
      if (home) { finish(0); return; }
      flow(-1, true);
    }
  });

  window.addEventListener("scroll", function () {
    if (state !== "running") syncIdle();
    /* 深一点的地方往上滚：先让页面自己滚，滚进作品页这一屏（1.55 屏内）
       就当场接上回滚，不用再补一格。滚轮手势 260ms 内算同一次。 */
    if (state === "done" && upIntentAt &&
        performance.now() - upIntentAt < 260 &&
        yNow() >= H * 0.85 && yNow() <= H * 1.55 - 4) {
      upIntentAt = 0;
      state = "running"; p = 1;
      setActive(true);
      startFlip(0);
    }
  }, { passive: true });

  /* ---------- 页内跳转 ---------- */
  function targetIndex(el) {
    var go = el.closest("[data-goto]");
    if (go) return parseInt(go.getAttribute("data-goto"), 10) || 0;
    var a = el.closest('a[href^="#"]');
    if (!a) return -1;
    var id = (a.getAttribute("href") || "").slice(1);
    if (id === "" || id === "top") return 0;
    var node = document.getElementById(id);
    var sc = node ? node.closest(".scene") : null;
    if (!sc) return -1;
    var scenes = [].slice.call(document.querySelectorAll(".void-stage .scene"));
    return scenes.indexOf(sc);
  }
  document.addEventListener("click", function (ev) {
    if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    var t = ev.target;
    if (!t || !t.closest) return;
    var el = t.closest("[data-goto], a[href^='#']");
    if (!el) return;
    var idx = targetIndex(el);
    if (idx < 0) return;
    if (state === "running") {
      ev.preventDefault(); ev.stopPropagation();
      return;
    }
    var y = yNow();
    if (idx === 1 && state === "idle" && y <= 1) {
      ev.preventDefault(); ev.stopPropagation();
      /* 和滚轮走同一条潮汐轴：标题被拉进视界、作品从洞里长出来。
         以前这里直接 finish(1) 落位，点「看看作品」是一帧换页，没有任何过渡 */
      flow(1, true);
      return;
    }
    if (idx === 0 && state === "done") {
      ev.preventDefault(); ev.stopPropagation();
      finish(0);
      return;
    }
    /* 从首屏点「答疑 / 关于」：先把页面落到作品页，再滚到目标段。
       不能交给旧 jumpTo 平滑滚过去 —— 首屏是 fixed 的，中途会压在作品页上。 */
    if ((idx === 2 || idx === 3) && state === "idle" && y <= 1) {
      ev.preventDefault(); ev.stopPropagation();
      finish(1);
      var targetId = idx === 2 ? "faq" : "about";
      window.requestAnimationFrame(function () {
        var node = document.getElementById(targetId);
        if (!node) return;
        var top = node.getBoundingClientRect().top + yNow();
        window.scrollTo(0, Math.round(top));
      });
    }
  }, true);

  function finish(at) {
    state = at >= 0.5 ? "done" : "idle";
    p = target = at;
    pendingFlow = 0;
    flip = null;
    setPage(at >= 0.5);
    setActive(false);
    if (at < 0.5) root.classList.add("tidal-returned");
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    last = 0;
    /* 直接点「作品」/ End 时没有 tick 的最后一帧，这里补一次终态。 */
    apply(at);
    draw(at);
    if (at < 0.5) {
      /* 回到首屏后把作品页放回文档位（它正好在视口下方，看不见）：
         之后用滚动条往下拖也能正常读到作品页，不必先走一遍过场。
         进场那边会先 apply(0) 把它重新压到屏幕外，不会闪整屏作品 */
      if (worksScene) {
        worksScene.style.transform = "";
        worksScene.style.opacity = "";
        worksScene.style.filter = "";
      }
      /* 回滚里首屏是被「揭开」的，body 的 opacity 由 applyReturn 直接写 1；
         落位后交还给样式表，别留一条 inline 的 1 压住以后的入场动画 */
      if (heroBody) heroBody.style.opacity = "";
      root.style.setProperty("--works-bg", "0");
    }
    /* 终态补完再退出回滚模式：上面的 apply(0) 还要按幕布落完的位置收尾 */
    returning = false;
    if (skirt) skirt.style.display = "none";
    /* 首屏已经落位（页面在 y=0），正文在视口下方，这时放回来不会闪 */
    root.classList.remove("tidal-return");
  }

  /* ---------- 主循环 ---------- */
  function tick(ts) {
    raf = 0;
    if (!active) return;
    if (flip) {
      var t = clamp((ts - flip.start) / flip.dur, 0, 1);
      /* 回滚走线性时间：幕布的下落曲线由 applyReturn 自己给（easeOut），
         这里再套一层 smooth 会把它拖成两段，手感反而黏 */
      var e = returning ? t : t * t * (3 - 2 * t);
      p = flip.from + (flip.to - flip.from) * e;
      if (t >= 1) p = flip.to;
    } else {
      p = target;
    }

    apply(p); draw(p);

    if ((target >= 0.9985 && p >= 0.9985) || (target <= 0.0015 && p <= 0.0015)) {
      finish(p >= 0.5 ? 1 : 0);
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  /* ---------- 首屏：潮汐撕扯 + 螺旋进洞 ---------- */
  function applyHero(q) {
    var i, g, u, r0, a0, r, a, x, y, dx, dy, th, sx, sy, blur, op;
    for (i = 0; i < heroGlyphs.length; i++) {
      g = heroGlyphs[i];
      r0 = Math.hypot(g.x - hole.x, g.y - hole.y);
      if (r0 < 2) continue;
      a0 = Math.atan2(g.y - hole.y, g.x - hole.x);
      /* 离洞越近越早被吃掉：字的上缘先走，下缘晚半拍。
         曲线必须是「后段加速」——前半程字还留在版面上，越接近洞口才越快被抽走；
         用 easeOut 会把整行字在 20% 处就糊成一团白色条码。 */
      var delay = clamp((g.y - hole.y) / H * 0.45, 0, 0.22);
      u = Math.pow(clamp((q - delay) / (1 - delay), 0, 1), 2.0);
      /* 只拉近 62%：字在还保持字形间距时就淡掉，不会被挤成洞心的一团白 */
      r = r0 * (1 - 0.62 * u);
      a = a0 + u * 1.15;
      x = hole.x + Math.cos(a) * r;
      y = hole.y + Math.sin(a) * r;
      dx = x - g.x;
      dy = y - g.y;
      th = a * 180 / Math.PI;
      sx = (1 - 0.34 * u) * (1 - 0.82 * u * u);
      sy = (1 + 1.9 * u) * (1 - 0.82 * u * u);
      blur = u * u * 3.2;
      /* 在字还没挤到洞心之前就淡掉：宁可“被吸淡”，也不要 13 个字叠成一团白色条码 */
      op = 1 - sstep(0.04, 0.40, u);
      g.el.style.transform =
        "translate3d(" + dx.toFixed(2) + "px," + dy.toFixed(2) + "px,0) " +
        "rotate(" + th.toFixed(2) + "deg) scale(" + sx.toFixed(3) + "," + sy.toFixed(3) + ") " +
        "rotate(" + (-th).toFixed(2) + "deg)";
      g.el.style.opacity = op.toFixed(3);
      g.el.style.filter = blur > 0.05 ? "blur(" + blur.toFixed(2) + "px)" : "";
    }

    for (i = 0; i < heroGroups.length; i++) {
      g = heroGroups[i];
      r0 = Math.hypot(g.x - hole.x, g.y - hole.y);
      a0 = Math.atan2(g.y - hole.y, g.x - hole.x);
      var pu = Math.pow(clamp((q - g.delay) / (1 - g.delay), 0, 1), g.delay < 0.1 ? 1.6 : 3.0);
      u = pu;
      r = r0 * Math.pow(1 - u, 1.2);
      a = a0 + u * 0.95;
      x = hole.x + Math.cos(a) * r;
      y = hole.y + Math.sin(a) * r;
      dx = x - g.x;
      dy = y - g.y;
      var sc = 1 - 0.92 * u;
      blur = u * u * 4.0;
      op = 1 - sstep(0.06, 0.46, u);
      g.el.style.transform =
        "translate3d(" + dx.toFixed(2) + "px," + dy.toFixed(2) + "px,0) " +
        "rotate(" + (u * 7).toFixed(2) + "deg) scale(" + sc.toFixed(3) + ")";
      g.el.style.opacity = op.toFixed(3);
      g.el.style.filter = blur > 0.05 ? "blur(" + blur.toFixed(2) + "px)" : "";
    }
    root.style.setProperty("--tmask", sstep(0.02, 0.12, p).toFixed(3));
  }

  /* ---------- 作品页：在洞口凝结，再沿反螺旋展开 ---------- */
  function cardTransform(item, condense, erupt, stagger) {
    var s = easeOut(clamp((erupt - stagger) / (1 - stagger), 0, 1));
    var pre = clamp(condense, 0, 1);
    var x, y, sc, rot, blur, op;
    if (erupt <= 0.0001) {
      x = hole.x; y = hole.y;
      sc = 0.018 + 0.062 * pre;
      rot = -9 * pre;
      blur = 8 - 3 * pre;
      op = 0;
    } else {
      var rT = Math.hypot(item.x - hole.x, item.y - hole.y);
      var aT = Math.atan2(item.y - hole.y, item.x - hole.x);
      var r = rT * Math.pow(s, 1.12);
      /* 反螺旋往「下」展开：卡片从洞口出来时不再绕到作品标题和说明上方。
         之前 +1.95 会让第一张卡从 y=173 掠过 y=200 的说明，像卡片压住了正文。 */
      var a = aT - (1 - s) * 0.65;
      x = hole.x + Math.cos(a) * r;
      y = hole.y + Math.sin(a) * r;
      sc = 0.08 + 0.92 * s;
      rot = -9 * (1 - s);
      blur = 6 * (1 - s);
      op = s;
    }
    item.el.style.transform =
      "translate3d(" + (x - item.x).toFixed(2) + "px," + (y - item.y).toFixed(2) + "px,0) " +
      "rotate(" + rot.toFixed(2) + "deg) scale(" + sc.toFixed(3) + ")";
    item.el.style.opacity = op.toFixed(3);
    item.el.style.filter = blur > 0.05 ? "blur(" + blur.toFixed(2) + "px)" : "";
  }

  function applyWorks(pre, erupt) {
    var i;
    /* 作品页改为「整页从下面升上来」：不再让卡片从洞口向四周炸开。
       先把旧版的逐卡 transform 清空，避免残留。 */
    for (i = 0; i < worksCards.length; i++) {
      worksCards[i].el.style.transform = "";
      worksCards[i].el.style.opacity = "";
      worksCards[i].el.style.filter = "";
    }
    if (worksHead) {
      worksHead.el.style.transform = "";
      worksHead.el.style.opacity = "";
      worksHead.el.style.filter = "";
    }
    if (worksScene) {
      /* 标题被吸的同一段，作品页就得从下面露头：
         位移从 p=0 就起步，p=.3 时作品头已接近视口底边，
         不再等标题吸完才托；opacity 比位移更早到位，露出的部分先变实。 */
      var riseS = smooth(clamp(p / 0.80, 0, 1));
      var rise = (1 - riseS) * (H + 80);
      var showS = smooth(clamp(p / 0.26, 0, 1));
      worksScene.style.transform = "translate3d(0," + rise.toFixed(2) + "px,0)";
      worksScene.style.opacity = showS.toFixed(3);
      /* 不要再给整页加 filter:blur——那是 1700×1067 的整层，2.5K/1.5x 下每帧要重糊 570 万像素，
         进场中段直接掉到十几帧；页面从下面升起时本来就在动，肉眼看不出少了这层模糊 */
      if (worksScene.style.filter) worksScene.style.filter = "";
    }
    var fo = smooth((p - 0.84) / 0.16);
    if (worksFoot) worksFoot.style.opacity = fo.toFixed(3);
    if (faqScene) faqScene.style.opacity = fo.toFixed(3);
    if (footerScene) footerScene.style.opacity = fo.toFixed(3);
  }

  /* 过渡期间页面被钉在 y=H，旧滚动 spy 会立刻把底部导航判成「作品」，
     哪怕首屏标题还在。这里按 p 接管：前半段仍是首页，过了洞口才切作品。 */
  function syncNav(idx) {
    var dock = document.querySelector(".dock");
    if (dock) {
      var on = dock.querySelector('[data-goto="' + idx + '"]');
      if (on && !on.classList.contains("is-active")) {
        var btns = dock.querySelectorAll("[data-goto]");
        var i;
        for (i = 0; i < btns.length; i++) {
          var b = btns[i];
          var active = b === on;
          b.classList.toggle("is-active", active);
          if (active) b.setAttribute("aria-current", "true");
          else b.removeAttribute("aria-current");
        }
        var db = dock.getBoundingClientRect(), bb = on.getBoundingClientRect();
        dock.style.setProperty("--pill-x", (bb.left - db.left).toFixed(1) + "px");
        dock.style.setProperty("--pill-y", (bb.top - db.top).toFixed(1) + "px");
        dock.style.setProperty("--pill-w", bb.width.toFixed(1) + "px");
        dock.style.setProperty("--pill-h", bb.height.toFixed(1) + "px");
        dock.classList.add("has-pill");
      }
    }
    var rail = document.querySelector(".void-rail");
    if (rail) {
      var ron = rail.querySelector('[data-goto="' + idx + '"]');
      if (ron && !ron.classList.contains("is-active")) {
        var rbtns = rail.querySelectorAll("[data-goto]");
        var j;
        for (j = 0; j < rbtns.length; j++) rbtns[j].classList.toggle("is-active", rbtns[j] === ron);
      }
    }
  }

  /* ---------- 回滚：作品页当幕布落下，首屏原地揭开 ---------- */
  /* 和进场不是同一条曲线的倒放：
     作品页压成实底后整块往下落，首屏不再被「反吸」回洞里，而是全程
     立在原地，被落下去的幕布逐段露出来。所以中段不会出现「旧页走了、
     新页还没长回来」的一块空屏，标题也不会在中途被拧成条码。 */
  function applyReturn(v) {
    var r = clamp(1 - v, 0, 1);
    /* 前 10% 行程只做一件事：把作品页的底压成实色。洞在字后面 60ms 内
       退干净，避免起手那一帧「洞突然被盖掉」的黑闪；实底铺满之前
       首屏本体不露头，也就不会从半透明的页面上透出两层字。 */
    var ink = smooth(clamp(r / 0.10, 0, 1));
    root.style.setProperty("--works-bg", ink.toFixed(3));
    /* 幕布整块下落：从它此刻的位置一路落到屏幕下方，滚深时多走的
       那一段也补齐，落完一定整块离开视口 */
    var slide = easeOut(clamp((r - 0.05) / 0.88, 0, 1));
    if (worksScene) {
      var span = Math.max(H + 60, H + 60 - returnFrom);
      worksScene.style.transform =
        "translate3d(0," + (slide * span).toFixed(2) + "px,0)";
      /* 裙边跟着幕布上沿走：幕布落多少，它就盖到哪儿，后面露出的
         首屏是干净的，不会有正文从幕布上方透出来 */
      if (skirt) skirt.style.top = (returnFrom + slide * span).toFixed(2) + "px";
      worksScene.style.opacity = r > 0.96 ? (1 - sstep(0.96, 1, r)).toFixed(3) : "1";
      worksScene.style.filter = "";
    }
    if (heroScene) heroScene.style.visibility = "visible";
    if (heroBody) heroBody.style.opacity = ink > 0.995 ? "1" : "0";
    /* script.js 的旧退场每帧都可能把标题压灰，这里每帧擦一次（写在它之后） */
    clearTitleAway();
    /* 实底铺满后，把作品页以外的正文整段藏掉：首屏是 fixed 透明层，
       正文留在下面会从首屏的字缝里透出来（滚深时 FAQ / 关于会叠字）。
       此刻那块已经被幕布的裙边盖住，所以这一下是看不见的。 */
    if (ink > 0.995) root.classList.add("tidal-return");
    window.__PV_TIDAL_P = v;
    /* 幕布落过大半时导航就翻回「首页」，别等落位那一下才跳 */
    syncNav(r > 0.5 ? 0 : 1);
    root.style.setProperty("--tmask", "0");
    setVeil(0);
  }

  function apply(v) {
    if (returning) { applyReturn(v); return; }
    /* 给 script.js 的实时光子环留一个进度：过渡前半段它让位给下面这层环，
       末段再淡回来，换页那一下（画布 opactiy 掉到 0）才不会闪掉一圈边 */
    window.__PV_TIDAL_P = v;
    /* 首屏不能等 q 曲线「预热」：滚第一格就要看到字被拉向洞口。
       之前 smooth(v/.5) 在 p<.18 几乎不动，屏幕像卡住，只有底部导航先跳成「作品」。 */
    var q = Math.pow(clamp(v / 0.5, 0, 1), 0.82);
    var pre = smooth(clamp(v / 0.5, 0, 1));
    /* 标题退场和作品出洞必须有重叠：标题在 p≈.3 基本消散，
       作品页从 .22 就开始往外长，等标题最后几笔进洞时，
       作品标题已经从同一个洞口露头；中段不再出现「只剩洞」的空拍。 */
    var erupt = smooth(clamp((v - 0.22) / 0.78, 0, 1));
    /* 字形退场只在前 35% 有变化：q 走到 1 之后每帧再写 17 个元素的
       transform/opacity/filter 没有任何视觉收益，反而是过场中段最大的一笔样式开销 */
    if (v <= 0.5) {
      if (q !== lastHeroQ) { applyHero(q); lastHeroQ = q; }
    } else if (lastHeroQ !== 1) {
      applyHero(1); lastHeroQ = 1;
    }
    applyWorks(pre, erupt);
    syncNav(v < 0.5 ? 0 : 1);
    /* 卡片落位后把作品页收成实底：洞的固定圆盘不会一直挂在作品标题后面。
       最后 10% 再把实底交还给透明 —— 静止的作品页本来就透出洞，
       不提前淡掉的话，落位那一帧洞会突然「亮」回来。 */
    var worksBg = smooth(clamp((v - 0.72) / 0.20, 0, 1)) *
      (1 - smooth(clamp((v - 0.90) / 0.10, 0, 1)));
    root.style.setProperty("--works-bg", worksBg.toFixed(3));
    /* 洞不靠全屏 veil 压暗：作品页与洞共处一屏，卡片从洞里长出来 */
    setVeil(0);
    /* 作品页从过渡一开始就停在它正常的滚动位置；首屏是 fixed 的，所以画面不跳。
       但旧自由滚动会在 y=H 把首屏整块标成 hidden、并把它停在最后一帧的缩小态。
       过渡前半段由这里把首屏重新立起来，字才有东西可被撕。 */
    if (heroScene && v < 0.5) heroScene.style.visibility = "visible";
    if (heroBody && v < 0.5) {
      heroBody.style.transform = "";
      heroBody.style.opacity = "1";
      heroBody.style.pointerEvents = "";
      heroBody.style.maskImage = "none";
      heroBody.style.webkitMaskImage = "none";
    }
  }

  /* ---------- 视界粒子：吸进去 / 吐出来 ---------- */
  function initParts() {
    parts = [];
    for (var i = 0; i < 150; i++) {
      parts.push({
        a: Math.random() * Math.PI * 2,
        f: 0.12 + Math.random() * 0.88,
        w: 0.6 + Math.random() * 1.6,
        o: 0.18 + Math.random() * 0.55,
        ph: Math.random() * Math.PI * 2,
        /* 过渡里尘埃不做薄盘：盘面压到 0.3 时，前侧物质会横穿暗盘，
           一颗颗读成“划痕盖在黑盘上”。这里让它们悬在球壳里（0.72–1.0），
           靠切向拖尾说明“在绕”，而不是靠压扁成一条带 */
        plane: 0.72 + Math.random() * 0.28
      });
    }
  }

  /* 一圈会呼吸的实边：多普勒偏亮（左侧 195° 附近最实）、两道慢波、极窄的回波。
     与首屏静止时那圈是同一套几何、同一套亮度分布，过渡里不会突然换一张“环” */
  function tidalRingGrad(hx, hy, base, t) {
    if (!ctx.createConicGradient) return "rgba(216,238,255," + base.toFixed(3) + ")";
    var g = ctx.createConicGradient(0, hx, hy);
    for (var i = 0; i <= 48; i++) {
      var th = i / 48 * Math.PI * 2;
      var raw = Math.max(0, Math.cos((th - 3.40) * 1.30));
      var dopp = Math.pow(raw, 1.5);
      var b = base * (0.025 + 0.975 * dopp);
      b *= 1 + 0.06 * Math.sin(th * 2 + t * 0.15);
      if (b < 0) b = 0;
      g.addColorStop(i / 48, "rgba(216,238,255," + b.toFixed(3) + ")");
    }
    return g;
  }

  function tidalRingPath(hx, hy, R, t) {
    ctx.beginPath();
    for (var i = 0; i <= 96; i++) {
      var th = i / 96 * Math.PI * 2;
      var rr = R * (1 + 0.0032 * Math.sin(th * 3 + 1.15) +
        0.0018 * Math.sin(th * 7 - 0.6 + t * 0.05));
      var x = hx + Math.cos(th) * rr, y = hy + Math.sin(th) * rr;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
  }

  function draw(v) {
    ctx.clearRect(0, 0, W, H);
    if (v <= 0.002 || v >= 0.998) return;
    var vis = sstep(0.01, 0.09, v) * (1 - sstep(0.72, 0.94, v));
    if (vis <= 0.002) return;
    /* 粒子比环早退：作品页上来之后，满屏的短划痕会读成雨丝 / 脏点，
       洞和环可以留，尘埃不该盖在新页面上 */
    var partVis = vis * (1 - sstep(0.55, 0.80, v));
    if (partVis <= 0.002) partVis = 0;
    var hx = hole.x, hy = hole.y, hr = hole.r;
    var conv = 1 - Math.abs(v - 0.5) * 2;      /* 1 在两端，0 在全闭 */
    var t = performance.now() * 0.001;
    var i, pt, rr, ang, x, y, a0, x0, y0, alpha, plane;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    /* 贴着视界的窄辉光：只铺到 1.32R。v56 的 0.78–1.55 宽渐变
       在 1440 上是一颗奶白球，把洞的硬边整个洗掉 */
    var ringG = ctx.createRadialGradient(hx, hy, hr * 1.02, hx, hy, hr * 1.36);
    ringG.addColorStop(0, "rgba(188,220,250," + (0.10 * vis).toFixed(3) + ")");
    ringG.addColorStop(0.35, "rgba(160,200,240," + (0.035 * vis).toFixed(3) + ")");
    ringG.addColorStop(1, "rgba(140,180,220,0)");
    ctx.fillStyle = ringG;
    ctx.beginPath();
    ctx.arc(hx, hy, hr * 1.36, 0, Math.PI * 2);
    ctx.fill();

    /* 光子球回波不再画一条同心细线：两条线并排就是“描边” */
    /* 实边：芯锐、外柔，亮度沿角度走多普勒。
       半径必须压在静止时那圈实边上（就是 hr）：1.042 会落在实边与外侧光晕
       之间的暗缝里，屏幕上看就是洞外又多出一圈细圆。 */
    ctx.strokeStyle = tidalRingGrad(hx, hy, 0.16 * vis, t);
    ctx.lineWidth = 3.2;
    tidalRingPath(hx, hy, hr * 1.0, t);
    ctx.stroke();
    ctx.strokeStyle = tidalRingGrad(hx, hy, 0.60 * vis, t);
    ctx.lineWidth = 0.95;
    tidalRingPath(hx, hy, hr * 1.0, t);
    ctx.stroke();

    /* 热点：过渡里比静止时走得快一点，读成“被搅起来的一勺物质” */
    var ha = 2.1 + t * 0.32;
    var hdopp = 0.30 + 0.70 * Math.max(0, Math.cos((ha - 3.40) * 1.30));
    var hR = hr * 1.0;
    var hpx = hx + Math.cos(ha) * hR, hpy = hy + Math.sin(ha) * hR;
    var hg = ctx.createRadialGradient(hpx, hpy, 0, hpx, hpy, hR * 0.11);
    hg.addColorStop(0, "rgba(232,247,255," + (0.34 * vis * hdopp).toFixed(3) + ")");
    hg.addColorStop(0.45, "rgba(205,233,255," + (0.10 * vis * hdopp).toFixed(3) + ")");
    hg.addColorStop(1, "rgba(200,230,255,0)");
    ctx.fillStyle = hg;
    ctx.beginPath(); ctx.arc(hpx, hpy, hR * 0.11, 0, Math.PI * 2); ctx.fill();
    ctx.lineCap = "round";
    var spans = [0.10, 0.30, 0.85], als = [0.40, 0.14, 0.032], wds = [1.5, 3.2, 6.6];
    for (i = 0; i < 3; i++) {
      ctx.strokeStyle = "rgba(226,244,255," + (als[i] * vis * hdopp).toFixed(3) + ")";
      ctx.lineWidth = wds[i];
      ctx.beginPath();
      ctx.arc(hx, hy, hR, ha - spans[i] * 0.5, ha + spans[i] * 0.5);
      ctx.stroke();
    }
    ctx.lineCap = "butt";

    /* 吸积粒子：摊在 1.14–3.0 个视界半径的盘面里，绕洞走。
       不做“从外圈收到一个正圆”——那会变成一圈虚线 loading */
    for (i = 0; i < parts.length && partVis > 0.002; i++) {
      pt = parts[i];
      plane = pt.plane;
      rr = hr * (1.14 + pt.f * 1.90);
      ang = pt.a + (1 - conv) * 1.4 + t * 0.09 * (v < 0.5 ? 1 : -1);
      a0 = ang - 0.014 * (1 + pt.w * 0.35);
      x = hx + Math.cos(ang) * rr;
      y = hy + Math.sin(ang) * rr * plane;
      x0 = hx + Math.cos(a0) * rr;
      y0 = hy + Math.sin(a0) * rr * plane;
      alpha = partVis * pt.o * (0.25 + 0.75 * conv) * 0.9;
      /* 视界里面不画：暗盘上出现会动的白点，读成坏点 */
      var pr = Math.hypot(x - hx, y - hy);
      var rim = sstep(hr * 0.99, hr * 1.12, pr);
      if (rim <= 0.01) continue;
      alpha *= rim;
      var g = ctx.createLinearGradient(x0, y0, x, y);
      g.addColorStop(0, "rgba(175,220,252,0)");
      g.addColorStop(1, "rgba(175,220,252," + alpha.toFixed(3) + ")");
      ctx.strokeStyle = g;
      ctx.lineWidth = 0.6 + pt.w * 0.45;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x, y); ctx.stroke();
      ctx.fillStyle = "rgba(188,228,255," + (alpha * 0.9).toFixed(3) + ")";
      ctx.beginPath(); ctx.arc(x, y, 0.5 + pt.w * 0.32, 0, Math.PI * 2); ctx.fill();
    }

    ctx.restore();
  }

  /* ---------- 启动 ---------- */
  window.addEventListener("resize", function () {
    if (state === "running") { finish(p >= 0.5 ? 1 : 0); }
    resize();
  }, { passive: true });

  resize();
  initParts();
  measureTargets();
  syncIdle();
  if (!active) applyStatic();
  if (state === "done") setVeil(0);

  window.__pvTidal = function () {
    return {
      state: state, p: p, target: target, active: active,
      y: yNow(), hx: hole.x, hy: hole.y, hr: hole.r,
      w: W, h: H
    };
  };
})();
