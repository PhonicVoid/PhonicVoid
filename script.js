/* Phonic Void · 站点交互 —— 无依赖
   ------------------------------------------------------------------
   核心模型：黑洞固定在视口中心，永不移动；页面滚动不再推着内容上移，
   而是把一个「满屏场景」推进视界 —— 向内收缩、旋转、模糊、熄灭。

   1. 一个 rAF 循环：读一次 scrollY，写场景 transform，再推一帧引力场。
   2. 场景只在 |d| < 1.08 时参与合成，其余整块 visibility:hidden。
   3. prefers-reduced-motion / 无 JS：退回普通文档流，黑洞仍在背景里，
      只做静态一帧星尘，页面完全可读。
   ------------------------------------------------------------------ */
(function () {
  "use strict";

  document.documentElement.classList.add("js-enabled");

  var docEl = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var reduceMotion = !!(mq && mq.matches);
  /* ?flow=off 关掉整段滚动吸入（保留静止版式和按钮换场），
     调参时用来对照「有变形 / 没变形」的同一帧 */
  if (/(?:^|[?&])flow=off(?:&|$)/.test(location.search)) reduceMotion = true;
  var TAU = Math.PI * 2;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function smoothstep(a, b, x) {
    var t = clamp01((x - a) / ((b - a) || 1e-6));
    return t * t * (3 - 2 * t);
  }
  /* 关键帧插值：段内用 smoothstep，两端导数为 0，轨迹不会出现折角 */
  function track(x, keys) {
    if (x <= keys[0][0]) return keys[0][1];
    for (var i = 1; i < keys.length; i++) {
      if (x <= keys[i][0]) {
        var a = keys[i - 1], b = keys[i];
        var t = smoothstep(0, 1, (x - a[0]) / ((b[0] - a[0]) || 1e-6));
        return a[1] + (b[1] - a[1]) * t;
      }
    }
    return keys[keys.length - 1][1];
  }

  /* 单调三次插值（PCHIP）。track 每段两端速度都为 0，
     密集关键帧连起来就是「起步—刹停—起步」，滚起来一顿一顿的；
     这里保证过节点时速度连续、又不过冲，吞吐才是「一口气拽进去」。 */
  function trackS(x, keys) {
    var n = keys.length;
    if (x <= keys[0][0]) return keys[0][1];
    if (x >= keys[n - 1][0]) return keys[n - 1][1];
    var i, h = [], dl = [], m = [];
    for (i = 0; i < n - 1; i++) {
      h[i] = keys[i + 1][0] - keys[i][0];
      dl[i] = (keys[i + 1][1] - keys[i][1]) / (h[i] || 1e-6);
    }
    m[0] = dl[0];
    m[n - 1] = dl[n - 2];
    for (i = 1; i < n - 1; i++) {
      if (dl[i - 1] * dl[i] <= 0) {
        m[i] = 0;
      } else {
        var w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
        m[i] = (w1 + w2) / (w1 / dl[i - 1] + w2 / dl[i]);
      }
    }
    for (i = 0; i < n - 1; i++) {
      if (x <= keys[i + 1][0]) {
        var t = (x - keys[i][0]) / (h[i] || 1e-6), t2 = t * t, t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * keys[i][1] + (t3 - 2 * t2 + t) * h[i] * m[i] +
               (-2 * t3 + 3 * t2) * keys[i + 1][1] + (t3 - t2) * h[i] * m[i + 1];
      }
    }
    return keys[n - 1][1];
  }

  var holeRoot = document.querySelector(".void-hole");
  var veilEl = document.querySelector(".void-veil");
  var flareEl = document.querySelector(".void-flare");
  var header = document.querySelector(".site-header");
  var stage = document.querySelector(".void-stage");
  var sceneEls = stage ? [].slice.call(stage.querySelectorAll(".scene")) : [];
  var heroInner = document.querySelector(".scene--hero .hero-inner");
  var heroKids = heroInner ? [].slice.call(heroInner.children) : [];
  var heroTrCache = {};
  var N = sceneEls.length;

  var vh = Math.max(1, window.innerHeight);
  var eatNow = 0;
  var swallowNow = 0;
  var kickNow = 0;
  var bodies = [];

  /* ================= 开屏 =================
     v51：开屏是一次连续的「镜头运动」，不是「一张截图被缩进洞里」。
     滚一下 → 镜头朝 Gargantua 推近：黑洞在画面里一点点长大，吸积盘被搅快、
     迎面的一侧被多普勒增亮；
     封面在镜头前方先一步落进视界（整块收向洞心、被潮汐竖向拉长、越近越暗），
     镜头跟着坠进去 —— 视界的黑从洞口向外吞掉整屏，边缘掠过一圈很细的亮环，
     全黑之后作品页从黑暗里被揭出来（像已经进到视界里面）。
     往上滚回封面：镜头被甩回去的一下带一点过冲（黑洞先涨一档再收回原尺寸），
     尘埃朝洞心收拢，封面随滚动从洞里长回来、落位压实。不闪白、不炸粒子。

     cam 是这台「摄影机」的全部状态，每一帧只在这里算一次：
       zoom   黑洞的放大倍率（= 镜头离视界的远近）
       blot   视界遮挡从洞心向外铺开的量（0–1），封面落进去的部分从这里熄灭
       beam   多普勒增亮（迎面的那一侧更亮）
       plunge 视界的黑向外扩张的量（0–1）
       black  全黑遮罩的不透明度（揭出作品页时从 1 退到 0）
     CSS 变量 --zoom / --hrm / --beam 与 WebGL 的 u_zoom / u_beam 都吃这一份。 */
  /* v54：这段不是「开屏动画」，是首屏 → 作品页的滚动过渡。
     it（0–1）不再由时间推，而是由滚轮 / 触屏 / 翻页键的累计量推：
     滚多少走多少，停手就停在原地，反向滚就倒着退。页面在 BLACK 之前
     钉在首屏、之后钉在作品页，换页藏在全黑那一格里完成。
     ── 时间轴仍然是 v52/v53 那一条，只是把「时间」换成了「滚动量」。 */
  /* v55：开屏已换成独立的「信号门」模块（opening.js）。
     旧 intro 的时间轴/输入先停用，避免两套过渡同时接管滚轮；
     下面的旧代码只作为回退参考，不再进入 running。 */
  var SIGNAL_GATE = true;
  var intro = { state: "idle", phase: "in", it: 0, target: 0, pageOn: 0,
    y0: 0, p0: 0, landed: 0, sear: 0, gulped: 0, arrived: 0, chromeHidden: 0 };
  /* 1 个 it 需要多少滚动量：0.62 个视口高度。一格滚轮（100px）≈ 0.18，
     触控板一划就能走完；反过来也按同一比例退。 */
  var INTRO_SCRUB = 0.62;
  /* 回（out）的轴：作品页在前 50% 里让开，封面一路从洞里长回来 ——
     两层错开走，页面不会先「唰」地消失、留一屏空星野，也不会在
     亮环还压在标题上时就把页面撤走。 */
  var INTRO_OUT_PULL = 0.50, INTRO_OUT_GROW = 0.78;
  /* 回轴的输入比例：一格滚轮让作品页让 ~200px，三格左右让开，
     剩下的行程留给封面长回来和镜头的过冲。 */
  var INTRO_SCRUB_OUT = 0.90;
  var introP = -1;
  /* 时间轴上的四个节点（都是 it 的比例）：
     封面在 [0, ABSORB_END] 里落进视界；镜头一路推近到 PLUNGE；
     [PLUNGE, BLACK] 视界的黑吞掉整屏；[REVEAL, 1] 把作品页从黑里揭出来。
     全黑只留 BLACK → REVEAL 这一小段（够跳一页就行）——
     黑屏本身不是目的地，只是坠入和揭出之间的一格 */
  var INTRO_ABSORB_END = 0.74, INTRO_PLUNGE = 0.62, INTRO_BLACK = 0.76, INTRO_REVEAL = 0.79;
  var cam = { zoom: 1, blot: 0, beam: 0, plunge: 0, black: 0 };
  function camReset() {
    cam.zoom = 1; cam.blot = 0; cam.beam = 0; cam.plunge = 0; cam.black = 0;
  }

  /* 封面的三层深度：药丸离洞口最近，先走；标题其次；说明、按钮和规格行最后。
     整块仍由 .scene-body 的吸入变换带着跑，这里只叠一点点额外的上移与收缩，
     让三层不是「一张截图等比缩小」，而是各走各的、先后被拽进洞。
     每层主体保持不透明 —— 看不见的部分交给视界黑盘去挡。

     但「细节先散、主体最后散」这一层是要的：整块等比缩到四成时，
     说明、按钮、规格行还清清楚楚地挂在标题下面，读起来就是一张缩小版的首页，
     不是一页正在被吃掉。所以给每层再挂一份各自深浅的退光 ——
     小的先走、标题压到最后，深度差就从这里出来。 */
  function heroLayer(i, lp, dy, ds, fade) {
    var el = heroKids[i];
    if (!el) return;
    var tr = "translate3d(0," + (-dy * lp).toFixed(2) + "px,0) scale(" +
      (1 - ds * lp).toFixed(4) + ")";
    if (heroTrCache[i] !== tr) { el.style.transform = tr; heroTrCache[i] = tr; }
    var ov = (1 - fade * lp).toFixed(3);
    if (el.__hov !== ov) { el.style.opacity = ov; el.__hov = ov; }
  }

  function heroLayers(p) {
    if (window.__TIDAL_ACTIVE) return;
    if (!heroKids.length) return;
    p = clamp(p, 0, 1);
    if (p <= 0.001) {
      for (var i = 0; i < heroKids.length; i++) {
        if (heroTrCache[i]) { heroKids[i].style.transform = ""; heroTrCache[i] = ""; }
        if (heroKids[i].__hov !== "1") { heroKids[i].style.opacity = ""; heroKids[i].__hov = "1"; }
      }
      return;
    }
    var lpPill = smoothstep(0.02, 0.52, p);
    var lpTitle = smoothstep(0.06, 0.64, p);
    /* 说明 / 按钮 / 规格行退得比标题早一档、也退得更干净：
       旧值在封面压到亮环上时还留着四成，白胶囊浮在光子环前面，
       一眼是「贴纸没有被吃」。现在同一时刻只剩两成多，先暗下去再被视界遮掉。 */
    var lpBody = smoothstep(0.10, 0.68, p);
    heroLayer(0, lpPill, 22, 0.10, 0.96);
    heroLayer(1, lpTitle, 12, 0.06, 0.30);
    for (var j = 2; j < heroKids.length; j++) heroLayer(j, lpBody, 10, 0.05, 1);
  }

  /* 开始演出时把首屏的入场动画收掉：否则 hero-rise 的 fill:both
     会一直压着这几个子元素的 transform，逐层吸入就写不进去 */
  function holdHero() {
    if (heroInner && !heroInner.classList.contains("has-intro")) {
      heroInner.classList.add("has-intro");
    }
  }

  /* ---------------- 视界几何 ----------------
     黑洞是 .void-backdrop 里的一张 2048×1152 贴图，视界圆在贴图里的
     圆心约 (1024, 300)、半径约 150（按暗区与光子环实测）。
     这里按 background-size / background-position 的规则把贴图坐标换算成
     视口像素，CSS 变量与画布粒子都吃这一份几何，黑洞、文字、粒子才不会各走各的。 */
  var IMG_W = 2048, IMG_H = 1152, IMG_CX = 1024, IMG_CY = 300, IMG_R = 150;
  var view = { w: 0, h: 0, hx: 0, hy: 0, hr: 0 };

  function measureHole() {
    var W = window.innerWidth, H = window.innerHeight;
    var sw, sh, ox, oy;
    if (W <= 640) {
      /* 手机竖屏：background-size: 210% auto; background-position: 50% 0% */
      sw = W * 2.10;
      sh = sw * (IMG_H / IMG_W);
      ox = (W - sw) / 2;
      oy = (H - sh) * 0;
    } else {
      var sc = Math.max(W / IMG_W, H / IMG_H);
      sw = IMG_W * sc; sh = IMG_H * sc;
      ox = (W - sw) / 2;
      oy = (H - sh) * 0.38;
    }
    var k = sh / IMG_H;
    view.w = W; view.h = H;
    view.hx = ox + IMG_CX * k;
    view.hy = oy + IMG_CY * k;
    view.hr = IMG_R * k;
    if (holeRoot) {
      /* 写到根节点上：视界几何除了 .void-hole，视界黑盘（.void-eclipse）也要用 */
      docEl.style.setProperty("--hx", view.hx.toFixed(1) + "px");
      docEl.style.setProperty("--hy", view.hy.toFixed(1) + "px");
      docEl.style.setProperty("--hr", view.hr.toFixed(1) + "px");
    }
  }

  /* ================= 一、场景推进 =================
     现在整站是「正常滚动」：第一屏（大标题）固定在视口里被视界吸走，
     后面的作品 / 答疑 / 页脚像子页一样顺着文档流滚过去，不再逐屏吞吐。
     逐屏吸附那一整套（stepTo / gestureStep / 手势累积）已经拆掉，
     滚动、键盘、触屏全部交还给浏览器。 */
  if (!reduceMotion && stage && N > 1) docEl.classList.add("void-on");

  for (var s0 = 0; s0 < N; s0++) {
    bodies[s0] = sceneEls[s0].querySelector(".scene-body");
  }
  /* 拆字在文件末尾、第一次 measureFlow() 之前做（deform 模块那时才初始化完） */

  function measureFlow() {
    vh = Math.max(1, window.innerHeight);
    measureHole();
    measureOrigins();
    lastS = -999;
    /* 尺寸变了以后进度会整体跳一下：让下一帧直接落位，别演一段惯性 */
    qReady = false;
    qStamp = 0;
  }

  /* 缩放的支点必须钉在视界上，而不是内容自己的中心。
     钉在中心，内容只是「原地缩小 + 平移」，看起来像镜头拉远；
     钉在视界，一缩就整块往洞里塌，连带着旋进吸积盘。 */
  function measureOrigins() {
    for (var i = 0; i < N; i++) {
      var b = bodies[i];
      if (!b) continue;
      var keep = b.style.transform, keepO = b.style.transformOrigin;
      b.style.transform = "none";
      b.style.transformOrigin = "0 0";
      var r = b.getBoundingClientRect();
      b.style.transform = keep;
      b.style.transformOrigin = keepO;
      if (!r.width || !r.height) continue;
      /* 锚点不能取整块 .scene-body 的中心：它是满屏容器，而真正有视觉重量的是
         里面那几块布局 —— 作品页的内容偏左，用容器中心当锚点，东西就会从洞的
         右下方「长出来」而不是从洞里出来。所以取直接子元素并集的中心当锚点。 */
      var ax = r.left + r.width / 2, ay = r.top + r.height / 2;
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (var c = 0; c < b.children.length; c++) {
        var cr = b.children[c].getBoundingClientRect();
        if (!cr.width || !cr.height) continue;
        if (cr.left < x0) x0 = cr.left;
        if (cr.top < y0) y0 = cr.top;
        if (cr.right > x1) x1 = cr.right;
        if (cr.bottom > y1) y1 = cr.bottom;
      }
      if (x1 > x0 && y1 > y0) { ax = (x0 + x1) / 2; ay = (y0 + y1) / 2; }
      /* 支点钉在这块「视觉重量」的中心，位移再把缩放后的中心送到视界上 ——
         位移和缩放是两件事、不会互相包含（钉在视界上缩放，等于已经含了一半位移，
         再补位移就是两倍，缩到极小那帧会冲出视界上方）。 */
      b.__org = ((ax - r.left) / r.width * 100).toFixed(2) + "% " +
        ((ay - r.top) / r.height * 100).toFixed(2) + "%";
      b.__cx = ax;
      b.__cy = ay;
      /* 支点在「本地坐标」里的位置，以及它在视口里的位置：
         逐字变形要在这两套坐标之间来回换，见 deform 模块 */
      b.__lox = ax - r.left;
      b.__loy = ay - r.top;
      b.__vx = ax;
      b.__vy = ay;
      deform.measure(i, b, r);
    }
  }

  /* ================= 一·五、逐字撕扯（潮汐变形） =================
     只有「整块缩小 + 视界遮挡」的时候，文字看起来一定是被一个圆盘盖住 ——
     字本身一处都没变形，再怎么调曲线也只是「越缩越小然后没了」。
     真实的东西落进黑洞，是先被潮汐沿径向拉成丝、横向收窄、被盘面带着绕成
     一道弧，最后细到看不见，而不是被切掉。

     所以这里把场景里的文字按「字 / 词」拆成内联块，每帧按它到视界的距离
     单独算一份 transform：越近，径向拉得越长、横向越窄、绕角越大、越暗，
     末段再整体收束到零。文字自己先走完「变形 → 消失」，
     .void-eclipse 那层遮挡只做兜底，圆形切边也就没机会露出来。

     ------------------------------------------------------------------
     坐标系：全部在 .scene-body 的「本地坐标」里算。
     父层每帧的 transform 是 translate ∘ 绕支点的 rotate·scale，
     所以先用它的逆映射把视界圆心搬回本地坐标（缩放、旋转都还原掉），
     字与洞的距离才是真的；写回时按本地坐标给每个字一份
     translate / rotate·scale·rotate，不跟父层打架。
     静止帧不参与：gate 由 sc 和 |d| 一起管，sc 还接近 1 时一个字都不动 ——
     首屏标题本来就压在洞口上，起手阶段要是先变形，那是排版烂了不是被吸。 */
  var deform = (function () {
    var on = !!(stage && !reduceMotion);
    var groups = [];
    var SEG = null;
    if (on) {
      try {
        if (window.Intl && window.Intl.Segmenter) {
          SEG = new Intl.Segmenter("zh-CN", { granularity: "word" });
        }
      } catch (err) { SEG = null; }
    }
    /* 影响半径：3 倍视界之外一点不动，0.70 倍视界之内已经收干净 */
    var R0K = 3, R1K = 0.7;

    function units(text, perChar) {
      /* 标题按单字拆（拉出来的丝才够细），正文按词拆 ——
         逐字拆拉丁字母会把单词在行尾劈开，逐词则不会 */
      if (perChar) return Array.from ? Array.from(text) : text.split("");
      var plain = text.split(/(\s+)/).filter(function (s) { return s.length > 0; });
      if (!SEG || typeof Symbol === "undefined" || !Symbol.iterator) return plain;
      var out = [], it = SEG.segment(text)[Symbol.iterator](), step;
      while (!(step = it.next()).done) out.push(step.value.segment);
      return out.length ? out : plain;
    }

    function split(body) {
      if (!on || !body) return;
      var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, null);
      var node, list = [];
      while ((node = walker.nextNode())) {
        var pe = node.parentNode;
        if (!pe || pe.nodeType !== 1) continue;
        /* v56 潮汐：首屏大标题也要逐字拆开 —— 它现在不是整块缩进洞，
           而是被潮汐拉成一条条细丝卷进视界。 */
        if (pe.closest && pe.closest("script,style,svg,canvas,noscript")) continue;
        if (!/\S/.test(node.nodeValue || "")) continue;
        list.push(node);
      }
      var cleared = [];
      function clipHost(el) {
        /* 渐变字要把渐变搬到每个字上，否则字色透明又没东西可裁 = 整行消失。
           渐变可能挂在祖先上（.hero-slogan 下面的 .hero-slogan-2），所以往上找 */
        for (var up = el; up && up !== body.parentElement; up = up.parentElement) {
          var ucs = window.getComputedStyle(up);
          if (ucs.backgroundImage && ucs.backgroundImage !== "none" &&
            (ucs.backgroundClip === "text" || ucs.webkitBackgroundClip === "text")) return { el: up, img: ucs.backgroundImage };
        }
        return null;
      }
      for (var k = 0; k < list.length; k++) {
        var n = list[k], par = n.parentNode, txt = n.nodeValue;
        if (!par || !txt) continue;
        var cs = window.getComputedStyle(par);
        var fs = parseFloat(cs.fontSize) || 14;
        /* 几条硬门槛，都是踩过的坑：
           1) flex / grid 容器里的裸文本本来是一个匿名 flex item，
              拆成多块就变成多个 item —— 容器的 gap 会把每个字撑开（胶囊、按钮就是这样炸的）；
           2) 小号等宽标签（≤13px）拆了收益为零，letter-spacing 还容易翻倍；
           3) background-clip:text 的渐变字：字色是透明的，渐变画在父级上，
              拆成子块以后子块拿不到渐变，字直接消失；而且父级留着渐变会
              在首字位置糊成一整块白——所以渐变要整体搬到子块、父级关掉。
              带 mask 的大字水印（.footer-watermark）不拆，搬过去会把整条渐隐打碎。 */
        var disp = cs.display || "";
        if (disp.indexOf("flex") >= 0 || disp.indexOf("grid") >= 0) continue;
        if (fs < 24) continue;
        var tint = /rgba\(0, 0, 0, 0\)|transparent/.test(cs.webkitTextFillColor || "");
        var masked = cs.maskImage && cs.maskImage !== "none";
        if (tint && masked) continue;
        var host = tint ? clipHost(par) : null;
        if (host && cleared.indexOf(host.el) < 0) cleared.push(host.el);
        var parts = units(txt, fs >= 26);
        if (parts.length < 2 && !host) continue;
        var frag = document.createDocumentFragment();
        for (var j = 0; j < parts.length; j++) {
          var part = parts[j];
          if (!part) continue;
          /* 空白留在裸文本里：包进 inline-block 会被压成 0 宽，词间距就没了 */
          if (!/\S/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
          var sp = document.createElement("span");
          sp.className = host ? "gl gl--clip" : "gl";
          if (host) sp.style.backgroundImage = host.img;
          sp.textContent = part;
          frag.appendChild(sp);
        }
        par.replaceChild(frag, n);
      }
      /* 渐变已经搬到每个字上了，宿主自己再留一份就会在首字位置糊成一块白 */
      for (var c = 0; c < cleared.length; c++) {
        cleared[c].style.backgroundImage = "none";
        cleared[c].style.webkitBackgroundClip = "border-box";
        cleared[c].style.backgroundClip = "border-box";
      }
      /* 板块 = 有底/有边/有图的那一层「面」（卡片、胶囊、按钮、图）。
         它们要整块一起变形：只有字在撕、卡片边框还笔直，就还是「贴纸」。
         板块里的字不再逐字处理 —— 父子叠乘两次会把字拉成双份。
         纯文字容器（无底无边）不进来，交给逐字那条路。
         铺满大半屏的背景层也不进来（一变形整屏糊成一张图，字全废）。 */
      var all = body.querySelectorAll("*"), out = [];
      for (var k2 = 0; k2 < all.length && out.length < 92; k2++) {
        var el2 = all[k2];
        if (el2.classList.contains("gl")) continue;
        var cs2 = window.getComputedStyle(el2);
        if (cs2.display === "none" || cs2.position === "fixed") continue;
        var rb = el2.getBoundingClientRect();
        if (rb.width < 16 || rb.height < 10) continue;
        var grad = cs2.webkitBackgroundClip === "text" || cs2.backgroundClip === "text";
        var bgc = cs2.backgroundColor || "";
        var panel = !grad && (
          (bgc && !/rgba\(0, 0, 0, 0\)|transparent/.test(bgc)) ||
          (cs2.backgroundImage && cs2.backgroundImage !== "none") ||
          parseFloat(cs2.borderTopWidth) > 0 || parseFloat(cs2.borderLeftWidth) > 0);
        if (panel && rb.width * rb.height > view.w * view.h * 0.5) panel = false;
        if (!panel && el2.querySelector(".gl")) continue;
        var nested = false;
        for (var up2 = el2.parentElement; up2 && up2 !== body; up2 = up2.parentElement) {
          if (out.indexOf(up2) >= 0) { nested = true; break; }
        }
        if (nested) continue;
        out.push(el2);
      }
      body.__chunks = out;
      var gls = [].slice.call(body.querySelectorAll(".gl")), own = [];
      for (var g2 = 0; g2 < gls.length; g2++) {
        var under = false;
        for (var a2 = gls[g2].parentElement; a2 && a2 !== body; a2 = a2.parentElement) {
          if (out.indexOf(a2) >= 0) { under = true; break; }
        }
        if (!under) own.push(gls[g2]);
      }
      body.__gls = own;
    }

    /* 量一次每个字的中心（本地坐标）。量之前必须先把自己的变形清掉，
       否则量到的是上一帧被拉扯过的位置 */
    function measure(i, body, rect) {
      if (!on) return;
      var gls = body && body.__gls;
      var chs = body && body.__chunks;
      if (chs) for (var c0 = 0; c0 < chs.length; c0++) {
        var ce0 = chs[c0];
        if (ce0.__d) { ce0.style.transform = ""; ce0.style.opacity = ""; ce0.__d = 0; }
      }
      if (!gls || !gls.length) { groups[i] = null; return; }
      var list = [];
      for (var k = 0; k < gls.length; k++) {
        var el = gls[k];
        if (el.__d) { el.style.transform = ""; el.style.opacity = ""; el.__d = 0; }
        var r = el.getBoundingClientRect();
        if (!r.width) continue;
        list.push(el, r.left + r.width * 0.5 - rect.left, r.top + r.height * 0.5 - rect.top);
      }
      groups[i] = { list: list, ox: body.__lox, oy: body.__loy, vx: body.__vx, vy: body.__vy };
      var ch = [];
      if (chs) for (var m = 0; m < chs.length; m++) {
        var ce = chs[m], rc = ce.getBoundingClientRect();
        if (!rc.width) continue;
        /* 存半宽半高：板块的「近边」比中心离洞近得多，
           强度要按近边算，版面才会整块朝洞口被扯出去 */
        ch.push(ce, rc.left + rc.width * 0.5 - rect.left, rc.top + rc.height * 0.5 - rect.top,
          rc.width * 0.5, rc.height * 0.5);
      }
      groups[i].ch = ch;
    }

    /* 把上一帧写进去的 transform / opacity 全部收回去。
       停稳（d≈0）时 gate 归零，apply 会直接返回；返回前必须清场，
       否则字和卡片会停在「滚到一半被扯歪」的那一帧：
       静止场景的标题被拉长、卡片被拧成平行四边形、标签被推出边框被裁掉。 */
    function reset(g) {
      if (!g) return;
      var L = g.list || [], C = g.ch || [], e, k;
      for (k = 0; k < L.length; k += 3) {
        e = L[k];
        if (e && e.__d) { e.style.transform = ""; e.style.opacity = ""; e.__d = 0; }
      }
      for (k = 0; k < C.length; k += 5) {
        e = C[k];
        if (e && e.__d) { e.style.transform = ""; e.style.opacity = ""; e.__d = 0; }
      }
    }

    function apply(i, dx, dy, ro, sx, sy, gate) {
      if (window.__TIDAL_ACTIVE) return;
      var g = groups[i];
      if (!g) return;
      var L = g.list;
      if (!L || !L.length || gate < 0.01) { reset(g); return; }
      var rad = ro * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
      var qx = view.hx - g.vx - dx, qy = view.hy - g.vy - dy;
      var hlx = g.ox + (qx * cs + qy * sn) / sx;
      var hly = g.oy + (-qx * sn + qy * cs) / sy;
      var hr = view.hr;
      /* 影响半径不能只跟着洞走：竖屏洞小（hr≈70），只按洞算的话整屏文字都落在
         「已经很近」的区间里，一滚就整块化掉，连「被拉长」都看不清。
         所以给一个不低于 0.36 屏高的底，横屏仍按洞算 */
      var R0 = Math.max(hr * R0K, view.h * 0.42), R1 = Math.max(hr * R1K, view.h * 0.07), span = R0 - R1;
      if (span <= 0) return;
      var el, gx, gy, ddx, ddy, rs, a, rr, arc, nr, nx, ny, u, u2, sr, st, sh, op2;

      for (var k = 0; k < L.length; k += 3) {
        el = L[k];
        if (!el.isConnected) continue;
        gx = L[k + 1];
        gy = L[k + 2];
        ddx = gx - hlx;
        ddy = gy - hly;
        /* 屏幕距离：本地偏移乘回父层缩放（旋转不改长度） */
        rs = Math.sqrt(ddx * ddx * sx * sx + ddy * ddy * sy * sy);
        if (rs > R0) {
          if (el.__d) { el.style.transform = ""; el.style.opacity = ""; el.__d = 0; }
          continue;
        }
        u = (R0 - rs) / span;
        if (u < 0) u = 0;
        u *= gate;
        if (u < 0.015) {
          if (el.__d) { el.style.transform = ""; el.style.opacity = ""; el.__d = 0; }
          continue;
        }
        u2 = u * u;
        /* 强度按 u³ 走，不按 u：离洞还远的时候（u<0.5）只给一点点拉伸，
           否则正文每一行字都在轻微歪斜，整屏都在抖，比不动还难看。
           真正拉开差距的是最后 15% 距离 —— 那才是「贴上去」的地方 */
        var e = u2 * u;
        /* 潮汐：沿「洞 → 字」的径向拉长，横向压窄。
           上限 2.6 倍 / 0.55 宽：保留字形轮廓，是「字被拉长」而不是「糊成一根针」 */
        sr = 1 + 0.45 * e;
        st = 1 / (1 + 0.28 * e);
        /* 绕角：切向被盘面带着走，一行直线因此弯成一道弧；
           字自己跟着倾一点，读起来是「顺流倒下去」而不是「整体平移」 */
        a = Math.atan2(ddy, ddx);
        arc = 0.16 * e;
        rr = Math.sqrt(ddx * ddx + ddy * ddy);
        nr = rr * (1 - 0.12 * e);
        nx = hlx + Math.cos(a + arc) * nr;
        ny = hly + Math.sin(a + arc) * nr;
        /* 收束只发生在最后一小段（u>0.96，已经压在视界上）：丝维持到最后，
           再一下收成一点。收早了，丝还没拉长就没了，画面里只剩一圈小碎片 */
        sh = 1 - 0.95 * smoothstep(0.96, 1, u);
        sr *= sh;
        st *= sh;
        op2 = 1 - smoothstep(0.95, 1, u);
        var adeg = a * 180 / Math.PI;
        el.style.transform =
          "translate3d(" + (nx - gx).toFixed(2) + "px," + (ny - gy).toFixed(2) + "px,0) " +
          "rotate(" + (adeg + arc * 60).toFixed(2) + "deg) " +
          "scale(" + sr.toFixed(3) + "," + st.toFixed(3) + ") " +
          "rotate(" + (-adeg).toFixed(2) + "deg)";
        el.style.opacity = op2.toFixed(3);
        el.__d = 1;
      }

      /* 刚性块：同一套几何，但横向压窄只给一半、径向拉伸只给三成，
         末段提前淡掉 —— 让「按钮/卡片」是跟着一起被拽进去、而不是钉在原地 */
      var C = g.ch;
      for (var c = 0; C && c < C.length; c += 5) {
        el = C[c];
        if (!el.isConnected) continue;
        gx = C[c + 1];
        gy = C[c + 2];
        var hw = C[c + 3] || 0, hh = C[c + 4] || 0;
        ddx = gx - hlx;
        ddy = gy - hly;
        rs = Math.sqrt(ddx * ddx * sx * sx + ddy * ddy * sy * sy);
        if (rs - Math.max(hw, hh) * Math.max(sx, sy) > R0) {
          if (el.__d) { el.style.transform = ""; el.style.opacity = ""; el.__d = 0; }
          continue;
        }
        u = (R0 - rs) / span;
        if (u < 0) u = 0;
        /* 近边比中心近得多：宽卡片的下半截还在外面，上面那截已经贴到环上了，
           强度按「最近的那条边」补一半，版面才是被拽出去而不是整体平移
           （全按近边算，宽卡片会整块胀开，所以只取一半） */
        var ox2 = Math.max(0, Math.abs(hlx - gx) - hw);
        var oy2 = Math.max(0, Math.abs(hly - gy) - hh);
        var rn = Math.sqrt(ox2 * ox2 * sx * sx + oy2 * oy2 * sy * sy);
        var un = (R0 - rn) / span;
        if (un > 1) un = 1;
        u += 0.5 * Math.max(0, un - u);
        u *= gate;
        if (u < 0.015) {
          if (el.__d) { el.style.transform = ""; el.style.opacity = ""; el.__d = 0; }
          continue;
        }
        u2 = u * u;
        /* 板块用 u² 而不是 u³：方块比字「重」，但一眼就能看出它是硬的，
           所以要在还看得清的时候就开始歪，不能等到最后一刻才动 */
        var ec = u2;
        /* 同一套几何，只是一块比一个字大得多，同样的倍率会像「整块被撕开」：
           径向 1.35 倍、横向压到 0.55、绕角 0.42 已经足够让方角变歪、直边变斜。
           亮度随拉伸一起掉（撑开就变薄），否则白胶囊到 0.4 屏还是画面里最亮的东西 */
        sr = 1 + 0.25 * ec;
        st = 1 / (1 + 0.22 * ec);
        a = Math.atan2(ddy, ddx);
        arc = 0.18 * ec;
        rr = Math.sqrt(ddx * ddx + ddy * ddy);
        nr = rr * (1 - 0.15 * ec);
        nx = hlx + Math.cos(a + arc) * nr;
        ny = hly + Math.sin(a + arc) * nr;
        sh = 1 - 0.9 * smoothstep(0.86, 1, u);
        sr *= sh;
        st *= sh;
        op2 = (1 - smoothstep(0.5, 0.85, u)) * (1 - 0.45 * ec);
        /* 差分自转：盘面里侧转得比外侧快，一块方板被切向拖成平行四边形 ——
           这一步才是「整块被拧了一下」，纯缩放永远只能给出「变小」。
           字太小看不出斜切，板块大，才需要单开一条 */
        var sk = 10 * ec;
        adeg = a * 180 / Math.PI;
        el.style.transform =
          "translate3d(" + (nx - gx).toFixed(2) + "px," + (ny - gy).toFixed(2) + "px,0) " +
          "rotate(" + (adeg + arc * 60).toFixed(2) + "deg) " +
          "skewY(" + sk.toFixed(2) + "deg) " +
          "scale(" + sr.toFixed(3) + "," + st.toFixed(3) + ") " +
          "rotate(" + (-adeg).toFixed(2) + "deg)";
        el.style.opacity = op2.toFixed(3);
        el.__d = 1;
      }
    }

    return { split: split, measure: measure, apply: apply };
  })();

  var lastS = -999;
  /* applyScene 每帧算出来的尺寸/不透明度，回给 renderFree 算「正压在视界上的量」。
     视界在封面「本地坐标」里的圆心（sceneHX/HY）回给封面自己的红移遮罩：
     封面会被位移 / 旋转 / 潮汐拉伸带着走，遮罩要先把洞心逆变换回本地才跟得上 */
  var sceneSc = 0, sceneOp = 0, sceneHX = 0, sceneHY = 0, sceneHR = 0;
  /* renderFree 算出来的吞咽热，loop 里喂给视界与画布 */
  var searNow = 0;
  /* 喂给强度（renderFree 导出）与罩层不透明度（GL 流场的渲染开关） */
  var feedNow = 0, veilNow = 0, shutNow = 0;
  /* WebGL 盘面流场活着的时候为 true：雾流层退位（运动长在贴图里，
     不再需要贴纸式的雾团顶着「不融合」的锅） */
  var glLive = false;

  var flowDir = 1;
  function applyScene(i, d) {
    var el = sceneEls[i];
    var body = bodies[i];
    /* 曲线按「离视界的距离」写：向下滚时 d>0 是离场、d<0 是入场；
       向上滚时正好反过来。用 e 统一成「离场为正」，反向才是同一条轨迹的回放 */
    var e = flowDir < 0 ? -d : d;
    sceneSc = 0;
    sceneOp = 0;
    if (!body) return;
    if (i === 0) el.classList.toggle("is-away", Math.abs(d) > 0.3);

    /* 停稳的窗口只有 ±0.08 —— 吸附之后每一帧的 d 不是 0 就是整数，
       中间不会停人，可读区就不必留那么宽。留宽了，滚轮推下去的头 120ms
       画面上什么都不动，看起来就是「没反应」 */
    if (d < -0.7 || d > 0.7) {
      if (el.__on !== false) {
        el.style.visibility = "hidden";
        el.__on = false;
        body.style.pointerEvents = "none";
      }
      return;
    }
    if (el.__on !== true) {
      el.style.visibility = "visible";
      el.__on = true;
    }

    var dir = i % 2 ? -1 : 1;
    /* 吞吐的节奏：拽住 → 猛然吸入 → 穿过地平线。三段速度差才是「吸」的来源。
       「吐」是爆发式的：0.12 屏内从洞里弹出到半大，然后慢慢落位（否则像淡入放大）；
       「吸」是被拖拽的：0.25 前几乎不动（张力），随后一路加速冲进视界。 */
    var sc = e >= 0
      ? trackS(e, [[0.02, 1], [0.05, 0.99], [0.10, 0.965], [0.16, 0.925], [0.22, 0.865],
        [0.30, 0.78], [0.38, 0.64], [0.46, 0.46], [0.54, 0.26], [0.62, 0.08], [0.66, 0.02]])
      : trackS(e, [[-0.56, 0.05], [-0.5, 0.16], [-0.44, 0.28], [-0.38, 0.4], [-0.32, 0.52],
        [-0.26, 0.63], [-0.2, 0.73], [-0.14, 0.82], [-0.1, 0.9], [-0.06, 0.96], [0, 1]]);
    /* 透明度只在真正越过视界时才收：内容一路保持清晰，消失主要靠黑盘遮挡，
       不靠整块变淡 —— 半透明的白字压在洞上就是一层灰，
       看起来像一张没擦干净的截图，而不是东西被吃掉。
       曲线比 v47 又收紧了一档：实心保持到 45%（开屏）/ 40%（自由滚动），
       之后在 16% / 12% 收到 0 —— 消失窗口正好落进 --sear 的热光区间，
       最后一段是「被光吃掉」而不是「灰影自己淡掉」。
       收得太晚也不行：缩到三四成时整块还清清楚楚压在洞口上，
       像贴了一张缩小的首页截图。 */
    var op = intro.state === "running"
      ? smoothstep(0.16, 0.45, sc)
      : smoothstep(0.12, 0.40, sc);
    /* 静止帧必须正好是 0°：曲线原来把 0 点放在 d=0.16，
       d=0 时仍留着约 0.5° 的倾斜 —— 每张卡片、每个标签都斜着停在那里，
       版式看上去像没对齐。这里把零点钉回 d=0，两侧各自展开。 */
    var ro = track(e, [[-1, -2.2 * dir], [-0.46, -1.0 * dir], [0, 0], [0.64, 2.2 * dir]]);
    sceneSc = sc;
    sceneOp = op;

    /* 吸入位移：内容不是往下沉，而是被拽向视界中心。
       黑洞在视口中线上方（--hy），所以被吸走时内容整体往上收，不会朝反方向跑。
       pull 只用来给一点旋进的切向滑移 —— 直上直下像电梯，带弧才像被旋进盘面。 */
    var inw = d < 0 ? -d : d;
    var pull = smoothstep(0.26, 0.64, inw);
    /* 支点钉在视界：缩小本身就是「塌进洞里」，位移只负责那一点旋转和最后的下坠 */
    if (body.__org && body.__orgSetter !== body.__org) {
      body.style.transformOrigin = body.__org;
      body.__orgSetter = body.__org;
    }

    /* 切向滑移 + 一点点额外下坠：
       支点已经在视界上，缩放本身就把内容中心一路带进洞里（sc→0 时中心正落在洞心），
       所以这里**不能**再叠一份 (1-sc)。叠了就是两倍位移，缩到极小的那一帧
       内容会飞到视界上方、贴着页头顶 —— 「从洞里吐出来」就一直不成立。
       只补一点额外下坠（sc - sc^1.35），让末段还在动，不「冻」在地平线上。 */
    /* 位移：把「缩放后的内容中心」送到视界圆心。
       支点现在在内容自己身上，缩放不会带任何平移，所以这里的 k = 1 - sc 是精确补位：
       sc=1 时中心在原位，sc=0 时中心正好落在洞心，永远不会越过视界跑到页顶。
       前后两幕用同一条式子的正反放 —— 出场是「中心一路被拽上洞」，
       入场是「中心从洞心一路被推回原位」，吸和吐就是同一个动作的两个方向。 */
    var pe = pull * pull * (3 - 2 * pull);
    var sw = Math.sin(pe * Math.PI) * 20 * dir;
    var cx0 = body.__cx || view.w / 2, cy0 = body.__cy || view.h / 2;
    /* 位移滞后于缩放：早段主要在原地收，晚段才被拽进洞口。
       原来 2.2 的指数让 70% 大小的封面已经走了近一半路，白字正好压在亮环上；
       0.72 让「压到洞口」发生在 40% 以下，那时整块已经能塞进视界 */
    var k = 1 - Math.pow(sc, e >= 0 ? 0.72 : 0.9);
    /* 目标点略高于视界圆心：最后那点残影才会落在黑盘里面被吃掉，
       而不是卡在光子环下方像一颗悬着的灰点 */
    var ty = view.hy - view.hr * 0.18;
    var dx = (view.hx - cx0) * k + sw;
    var dy = (ty - cy0) * k + Math.abs(sw) * 0.28;
    /* v52 起手的「被拽一下」：镜头真正开吃之前，封面先向上让 5px。
       旧版前 300ms 封面一动不动，滚轮落下像没反应；现在第一帧就有位移，
       但幅度只有几像素，不会抢在镜头推近之前把封面拉走。 */
    if (intro.state === "running" && intro.phase === "in") {
      dy -= smoothstep(0, 0.10, intro.it) * 5;
    }
    sceneSc = sc;
    sceneOp = op;

    /* 管状化：被吸进去的那一段，整块沿「指向洞心」的方向被拉长、横向被收窄，
       字会短暂变成一道竖着的窄条 —— 这一下是「穿过洞口」唯一的证据，
       只缩小不加这一层，就是镜头拉远、页面缩小，怎么调都生硬。
       包络直接挂在 sc 上（不是挂在 |d| 上），所以吸和吐自动是同一个动作的正反放：
       内容越接近洞口越细长，出了洞口就恢复比例。 */
    var tide = (1 - smoothstep(0.35, 0.75, sc)) * smoothstep(0.02, 0.16, sc);
    /* 只改长宽比、不改绝对高度，而且幅度要小：整块页面被压扁看起来是布局崩了，
       不是被吸走；真正给「吸」感觉的是位移和速度，不是变形。
       变形只在「已经很接近洞口」的小尺寸阶段才明显 —— 大尺寸下拉伸会把首屏标题
       挤成一条竖条，那不是吸进去，那是排版坏了 */
    var sx = sc * (1 - tide * 0.14);
    var sy = sc * (1 + tide * 0.34);
    /* 起手镜头向前压的那一点点「涨」：封面在 0–350ms 先大 0.8%，再被潮汐收走。
       「先靠近、再被撕开」两段方向相反的运动叠在一起，
       第一秒才不是「静止 → 突然缩小」的一条折线。 */
    if (intro.state === "running" && intro.phase === "in") {
      var push = 1 + 0.008 * smoothstep(0, 0.10, intro.it) *
        (1 - smoothstep(0.20, 0.42, intro.it));
      sx *= push; sy *= push;
    }

    /* 视界前的湍流颤动：最后的行程里整块不再匀速滑入 ——
       潮汐力把内容撕出一点小幅摆动，幅度只有两三像素，
       「一张截图匀速滑进洞口」的那股贴图感就从这里破掉。
       只在管状化已经明显、尺寸已经很小的末段出现，大尺寸下不动。
       （这一段必须排在 tide / sx / sy 之后：var 只有声明会提前，赋值不会 ——
       原先排在 tide 之前，算出来一直是 NaN，这层颤动从来没生效过） */
    var jit = tide * (1 - smoothstep(0.10, 0.30, sc)) * 3.4;
    if (jit > 0.05) {
      var jt = performance.now() * 0.001;
      dx += (Math.sin(jt * 21.7) + Math.sin(jt * 13.1 + 1.7) * 0.6) * jit;
      dy += (Math.cos(jt * 17.3) + Math.sin(jt * 11.7 + 4.2) * 0.6) * jit;
    }

    /* 视界在封面本地坐标里的圆心：把视口里的洞心先减掉位移，再逆旋转、
       逆缩放（见 deform 模块的两套坐标）。遮罩跟着封面一起被拉伸成椭圆，
       落进去的那部分正好在光子环里熄灭 */
    var hvx = view.hx - cx0 - dx, hvy = view.hy - cy0 - dy;
    var hcr = Math.cos(-ro * 0.0174533), hsr = Math.sin(-ro * 0.0174533);
    sceneHX = (body.__lox || 0) + (hvx * hcr - hvy * hsr) / sx;
    sceneHY = (body.__loy || 0) + (hvx * hsr + hvy * hcr) / sy;
    /* 红移遮罩的半径（本地 px）：视口里要盖住的圆是 hr × zoom × blot，
       除以缩放的几何均值换算回本地 */
    sceneHR = (view.hr * cam.zoom * cam.blot) / Math.sqrt(Math.max(0.0004, sx * sy));

    var tr =
      "translate3d(" + dx.toFixed(2) + "px," + dy.toFixed(2) + "px,0) " +
      "rotate(" + ro.toFixed(2) + "deg) scale(" + sx.toFixed(4) + "," + sy.toFixed(4) + ")";
    if (body.__tr !== tr) { body.style.transform = tr; body.__tr = tr; }
    var opS = op.toFixed(3);
    if (body.__op !== opS) { body.style.opacity = opS; body.__op = opS; }
    /* 不再给整块场景挂 filter：blur/brightness 会让这一层在过渡中途反复建/毁图层，
       1440 上正好卡在旧幕退场那 200ms，手一走就顿一下 */

    /* 逐字撕扯：只按「离开原位多远」开门。
       以前这里还乘了一个 sc 的权重，结果是字都还没开始缩、视界已经把中间那几颗吃掉了，
       旁边的字却纹丝不动 —— 一眼就是「圆盘盖上去」。变形必须先于遮挡发生 */
    var gate = smoothstep(0.1, 0.26, inw);
    deform.apply(i, dx, dy, ro, sx, sy, gate);

    var pev = op < 0.55 ? "none" : "";
    if (body.__pe !== pev) { body.style.pointerEvents = pev; body.__pe = pev; }
  }

  var spyIndex = -1;
  var lastVars = {};

  /* 吸进去这件事要比手慢一点点。
     滚动是手给的位移，画面如果 1:1 跟着走，读起来是「页面在滚」；
     让画面慢个 ~90ms 追上去，同一段位移就变成「有质量的东西被拖过去」——
     这是整段开屏里唯一一处不跟手的延迟，也只加在这里。
     跳转 / 锚点 / 尺寸变化直接落位，不留一段莫名其妙的补间。 */
  var qSmooth = 0, qReady = false, qStamp = 0;

  /* 自由滚动只有一件事要逐帧算：首屏被吸走多少。
     p 就是「已经滚过了首屏的百分之几」，0 是停稳、1 是整屏过完。
     其余场景不再做任何变换 —— 它们就是文档流里的普通段落，跟着滚动条走。 */
  function renderFree(y, pForced) {
    var forced = typeof pForced === "number" && pForced >= 0;
    var p = forced ? clamp(pForced, 0, 1) : clamp(y / vh, 0, 1);
    var qTarget = p * 0.70;
    if (forced || !qReady) { qSmooth = qTarget; qReady = true; }
    else {
      var now = performance.now();
      var dts = qStamp ? Math.min((now - qStamp) / 1000, 0.05) : 1 / 60;
      qStamp = now;
      var dq = qTarget - qSmooth;
      /* 一次跳很远（导航、锚点、刷新恢复）就别演惯性了，直接落位 */
      if (Math.abs(dq) > 0.30) qSmooth = qTarget;
      else {
        qSmooth += dq * (1 - Math.pow(0.0009, dts));
        if (Math.abs(qTarget - qSmooth) < 0.0004) qSmooth = qTarget;
      }
    }
    var q = qSmooth;
    /* 视觉进度用平滑后的值，可见性判定仍用真实值 —— 否则快速滚过首屏时，
       最后那一下「消失」会卡在半路上 */
    var pv = clamp(q / 0.70, 0, 1);
    if (q > lastS + 1e-5) flowDir = 1;
    else if (q < lastS - 1e-5) flowDir = -1;
    lastS = q;

    applyScene(0, q);
    heroLayers(pv);

    /* 开屏（in）期间这一段的时间轴位置：cam 由 loop 每帧先算好，
       renderFree 只负责把「镜头走到哪」翻译成各层的量 */
    var introIn = intro.state === "running" && intro.phase === "in";
    var introOut = intro.state === "running" && intro.phase === "out";
    var introRun = introIn || introOut;
    var itIn = introIn ? intro.it : 0;

    /* 罩层：自由滚动时，封面开始被拽走就缓缓压暗底片，到镜头推进时已经是深底。
       开屏期间罩层不参与 —— 黑洞要一路亮着长大，压暗交给坠入时视界的那层黑；
       全黑之后、作品页被揭出来之前，罩层才一次落到位（这一下藏在全黑里） */
    if (veilEl) {
      var veil;
      if (introIn) {
        veil = smoothstep(INTRO_BLACK, INTRO_REVEAL, itIn) * 0.985;
      } else if (introOut) {
        veil = smoothstep(0.34, 0.90, pv) * 0.985;
      } else {
        /* 自由滚动（含深链/导航落位）：封面离场时罩层压暗，作品页落位时
           退干净 —— 洞要留在作品后面继续活着；再往下到答疑/页脚才重新压满。
           v57：这条曲线必须和 opening.js 的 syncIdle 一致，否则内部 veilNow
           停在 0.985、glflow.render 整段跳过，深链进来就是一颗黑心死洞 */
        var yv = y / vh;
        var arrive = 1 - smoothstep(0.78, 0.98, yv);
        var deep = clamp((yv - 1.08) / 0.40, 0, 1);
        veil = Math.max(smoothstep(0.34, 0.90, pv) * arrive, deep) * 0.985;
      }
      veilNow = veil;
      var veilS = veil.toFixed(3);
      if (veilEl.__v !== veilS) {
        veilEl.__v = veilS;
        veilEl.style.setProperty("--veil", veilS);
      }
    }

    /* 视界黑盘与暗晕：只在首屏被吸进去的那一段亮起来。
       两处都必须随「滚过首屏」本身收干净，否则作品段滚到洞下面时
       会被一层亮晕/黑盘一直糊着（eat 挂在收缩后的进度上会永远停在 1） */
    var eat = introOut ? 0 : (introIn
      ? smoothstep(0.02, 0.20, itIn) * (1 - smoothstep(INTRO_BLACK - 0.05, INTRO_BLACK, itIn))
      : smoothstep(0.06, 0.3, pv) * (1 - smoothstep(0.72, 0.95, pv)));
    /* 视界黑盘单独一个时间轴：封面保持清晰，所以黑盘等在封面真正缩进洞口时
       再合上（0.78–0.90），到整屏过完的最后一小段退净 —— 不然滚到作品段时，
       盘会把「01 / WORKS」那行一起压黑。
       不能提前：字现在是不透明的，盘早来会在标题正中咬出一个圆洞。
       开屏（in）期间黑盘整段不亮：封面落进视界的部分由封面自己的红移遮罩
       （--hrm）在光子环里熄灭，不需要再压一块黑圆上去。
       v52：回滚（out）也不亮 —— out 从作品页起步，scroll 还在 1.0 附近，
       pv 经过 0.94–0.78 时这枚「洞的复刻层」会在页面顶上合一下再开，
       读作一枚黑盘+亮环浮在作品页头部（慢放 80–120ms 看得很清楚）。
       回滚的「吐」由封面长大和全黑罩退场来说，不需要这块盘。 */
    var shut = introRun
      ? 0
      : smoothstep(0.78, 0.90, pv) * (1 - smoothstep(0.94, 1, pv));
    /* 喂进去的那一份：封面越接近视界，环就越亮一点。
       只在「有东西正掉进去」的这一段存在（起来 0.08、落定前收干），
       所以静止时环回到自己的常亮，不会一直烧着。
       这是整段演出里唯一「黑洞对内容有反应」的证据 —— 少了它，
       画面只是把一页缩小，洞全程是张不动的贴图。
       开屏（in）期间换成吃镜头：滚轮一动环就先应一下，随镜头推进一路烧亮，
       坠入前收干 —— 贴图自己的光子环 + 那圈实边一起变亮 */
    var feed = introOut ? 0 : (introIn
      ? smoothstep(0.00, 0.14, itIn) * (1 - smoothstep(INTRO_BLACK - 0.05, INTRO_BLACK, itIn))
      : smoothstep(0.08, 0.52, pv) * (1 - smoothstep(0.74, 0.98, pv)));
    /* 开屏期间不要「吞咽热环」那一套：它会在封面缩到一半时叠出一圈
       比洞大两倍的柔光，整块封面变成气泡里的一张贴纸。
       开屏的光只留在贴图自己的光子环上 */
    var swallow = intro.state === "running" || q >= 0.98 ? 0 :
      sceneOp * Math.exp(-Math.pow((sceneSc - 0.52) / 0.3, 2)) *
      (1 - smoothstep(0.78, 0.96, sceneSc));

    /* 吞咽热（--sear）：开屏专属，挂在「封面正在穿过视界」的那一段
       （0.30–0.50 起落，0.74 前收干）。旧的 --swallow 是高斯 window，
       峰值落在封面还半大的时候，会叠出一圈大柔光；sear 的峰值刻意压到
       封面已经缩进视界口之后 —— 热环、光子环、贴图一起烧起来的时候，
       画面里已经没有「半大封面」可洗了。回滚（out）不给：吐出的段落
       靠 flare 一记细环收场，不另起一层热。 */
    searNow = introIn
      ? smoothstep(0.30, 0.50, pv) * (1 - smoothstep(0.74, 0.92, pv))
      : 0;

    /* 首屏收干以后就别再占着那层 fixed 了：opacity 已经是 0，但可见性还在，
       读屏和 Tab 都会继续撞见它 */
    var gone = pv >= 0.95;
    if (sceneEls[0] && sceneEls[0].__gone !== gone) {
      sceneEls[0].__gone = gone;
      sceneEls[0].style.visibility = gone ? "hidden" : "visible";
    }

    eatNow = eat;
    swallowNow = swallow;
    feedNow = feed;
    shutNow = shut;
    if (holeRoot) {
      function setVar(k, v) {
        if (lastVars[k] !== v) { docEl.style.setProperty(k, v); lastVars[k] = v; }
      }
      /* 只在数值真的变了才写 documentElement 的自定义属性：
         每帧重写会让整页所有 var(--eat) 的图层重算一遍，静止时也不例外 */
      setVar("--eat", eat.toFixed(3));
      setVar("--feed", feed.toFixed(3));
      setVar("--sink", "0.0000");
      setVar("--swallow", swallow.toFixed(3));
      setVar("--sear", searNow.toFixed(3));
      setVar("--shut", shut.toFixed(3));
      setVar("--bite", (110 + q * 140).toFixed(1));
      /* 镜头：黑洞的放大倍率与多普勒增亮。只在真的变了才写 */
      setVar("--zoom", cam.zoom.toFixed(4));
      setVar("--beam", cam.beam.toFixed(3));
    }
    /* 封面自己的红移遮罩：开屏期间，落进视界的部分在光子环里熄灭
       （圆心与半径都是封面本地坐标，由 applyScene 换算好）。
       --hrm 为 0 时两个停靠点重合，遮罩等于不存在 */
    if (bodies[0] && !reduceMotion) {
      var b0 = bodies[0];
      var hrm = introIn ? sceneHR.toFixed(1) + "px" : "0px";
      var hmx = sceneHX.toFixed(1) + "px", hmy = sceneHY.toFixed(1) + "px";
      if (b0.__hrm !== hrm) { b0.__hrm = hrm; b0.style.setProperty("--hrm", hrm); }
      if (b0.__hmx !== hmx) { b0.__hmx = hmx; b0.style.setProperty("--hmx", hmx); }
      if (b0.__hmy !== hmy) { b0.__hmy = hmy; b0.style.setProperty("--hmy", hmy); }
    }
  }

  /* 当前所在段落：拿每个场景顶边和「视口 42% 那条线」比，
     最后一个已经越过线的就是当前位置。文档流里没有"整屏吸附"，
     这条线就是唯一的判据；页脚 id=about 对不上任何分区，底部自然不亮。 */
  function updateSpyAt(y) {
    /* 子页没有场景栈，Dock 高亮由 sub.js 按区块自己算，这里不能插手 */
    if (!stage || !N) return;
    /* 演出期间冻住高亮：
       进的时候镜头还在推进，提前换到「作品」胶囊会在画面正中横着滑一段；
       回的时候等镜头真的回到顶上（y≤1）再换，那时封面已经长出洞口，
       Dock 就不该还停在「作品」 */
    if (intro.state === "running") return;
    var pick = 0, line = vh * 0.42;
    for (var i = 0; i < N; i++) {
      if (!sceneEls[i]) continue;
      if (sceneEls[i].getBoundingClientRect().top <= line) pick = i;
    }
    var maxY = docEl.scrollHeight - vh;
    if (maxY > 4 && y >= maxY - 2) pick = N - 1;
    if (pick === spyIndex) return;
    spyIndex = pick;
    updateSpy(y);
  }

  /* ================= 二、引力场画布 =================
     一层贴图黑洞之外，还要有东西在「动」，吸才成立：
     大部分尘埃贴着吸积盘这一平面绕转（y 按 PLANE 压扁成薄盘），
     越靠里转得越快、同时被往里拉；另一小撮稀疏地悬在球壳上。
     起手/吞咽时整体加速、拖尾拉长。静止时只是极慢的绕转，
     不会像放射状划痕或波纹那样抢戏。子页没有场景栈，不注入画布。

     v51：同一块画布还多了一层「透镜层」（.void-lens，z4，压在罩层与内容之上），
     画镜头离视界足够近才会看到的一件事 —— 坠入：视界的黑从洞口向外吞掉整屏，
     边缘掠过一圈很细的亮环（迎面的一侧多普勒增亮），全黑之后再把它退掉、揭出作品页。
     原先从内容中心炸出去的放射状流光（海胆）整层撤掉：它读起来是烟花，
     不是引力；镜头在动这件事交给黑洞长大和尘埃外掠来说。 */
  var field = (function () {
    var empty = {
      resize: function () {}, setBoost: function () {}, kick: function () {}, burst: function () {},
      setFlow: function () {}, calm: function () {}, step: function () {}, draw: function () {},
      setParallax: function () {}
    };
    if (!stage) return empty;

    var canvas = document.createElement("canvas");
    canvas.className = "star-canvas";
    canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas);

    var ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return empty;

    /* 透镜层的独立画布（.void-lens，z4）：星尘画布在 z1、罩层 z2、内容 z2–3，
       坠入时的黑必须压在这一切之上，才能真的「吞掉整屏」 */
    var lcanvas = document.createElement("canvas");
    lcanvas.className = "void-lens";
    lcanvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(lcanvas);
    var lctx = lcanvas.getContext("2d", { alpha: true });

    /* 透镜层只画一样：坠入时视界黑边掠过画面的那圈亮环，和揭出作品页的全黑。
       不另画绕着洞转的「透镜弧」—— 试过一版（26–34 条贴着视界的切向细弧），
       慢放里读出来是一圈圈白色划痕和轨道线，贴不上「照片被镜头吃进去」的感觉；
       回滚时那圈向外扫的细环也试过，读成多套了一层靶圈，同样撤掉。
       而 Gargantua 的透镜本来就画在贴图里（盘面翻到洞上方的那一圈） */

    /* 盘面雾流：绕视界慢速公转的四团雾（.void-mist，贴图之上、视界实边之下）。
       贴图里绕到洞前的那坨物质是死的 —— 这里补一层真正在动的东西：
       差速自转（里圈快、外圈慢），静止时极慢地漂，
       吞咽时随 boost 被搅快（速度项乘了 1 + boost * 1.7）。
       每帧只写四条 transform 字符串，全是合成层上的平移旋转。 */
    var mistEls = [].slice.call(document.querySelectorAll(".void-mist i"));
    /* rw：轨道半径（× 视界半径）；va：角速度 rad/s；wf/wp：半径呼吸 */
    var mistCfg = [
      { rw: 1.14, va: 0.062, wf: 0.70, wp: 1.3 },
      { rw: 1.62, va: 0.045, wf: 0.52, wp: 4.1 },
      { rw: 2.10, va: 0.031, wf: 0.36, wp: 2.2 },
      { rw: 2.40, va: 0.022, wf: 0.28, wp: 5.0 }
    ];
    var mistA = mistEls.map(function () { return Math.random() * TAU; });

    var dpr = 1, W = 0, H = 0;
    var parts = [];
    var streams = [];
    var boost = 0, boostTarget = 0, tNow = 0;
    var flow = 0, flowTarget = 0;
    var CX = 0, CY = 0, HR = 120, RMAX = 480;
    var px = 0, py = 0, ptx = 0, pty = 0;
    /* 视差：--plx/--ply 的同一份值（由文件末尾的指针视差模块推过来）。
       贴图、CSS 实边、画布光环必须吃同一个数，指针一动才不会分成两张皮 */
    var parX = 0, parY = 0;
    var ringLive = false;
    /* 流丝头部的软光斑：三种冷调各烘一张 32px 小图，画的时候 drawImage。
       以前每根流丝每帧 createLinearGradient，DPR2 下 144 张渐变直接吃掉一半帧率 */
    var glowSpr = null;
    var conicG = null, conicAt = -1e9;

    window.addEventListener("pointermove", function (e) {
      if (!W || !H) return;
      ptx = e.clientX / W - 0.5;
      pty = e.clientY / H - 0.5;
    }, { passive: true });

    function spawn(p, anywhere) {
      var disc = Math.random() < 0.72;
      var minR = HR * (disc ? 1.06 : 1.3);
      /* 半径向下沉，靠视界的一端更密：看起来像被摊开的薄盘，而不是一圈灯带 */
      var t = anywhere ? Math.random() : Math.pow(Math.random(), 0.55);
      p.disc = disc;
      p.plane = disc ? 0.34 : 0.95;
      /* 盘面是有厚度的：给每颗一个固定的小垂直偏移，否则会压成一条硬线 */
      p.lift = disc ? (Math.random() - 0.5) * HR * 0.62 : (Math.random() - 0.5) * HR * 0.5;
      p.r = minR + t * ((disc ? RMAX * 0.86 : RMAX) - minR);
      p.a = Math.random() * TAU;
      p.size = disc ? 0.5 + Math.random() * 0.85 : 0.4 + Math.random() * 0.5;
      p.alpha = disc ? 0.16 + Math.random() * 0.34 : 0.05 + Math.random() * 0.13;
      p.ph = Math.random() * TAU;
      p.sp = 0.6 + Math.random() * 1.4;
      p.tone = Math.random() < 0.18 ? 2 : (Math.random() < 0.34 ? 1 : 0);
      p.vr = 0;
      p.va = 0;
      return p;
    }

    function makeGlow(rgb) {
      var c = document.createElement("canvas");
      c.width = c.height = 32;
      var g = c.getContext("2d");
      var gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
      gr.addColorStop(0, "rgba(" + rgb + ",1)");
      gr.addColorStop(0.35, "rgba(" + rgb + ",0.55)");
      gr.addColorStop(1, "rgba(" + rgb + ",0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, 32, 32);
      return c;
    }

    function build() {
      parts.length = 0;
      var n = Math.round(clamp((W * H) / 13000, 56, 175));
      for (var i = 0; i < n; i++) parts.push(spawn({}, true));
      /* 盘面流丝：不落进洞里、只沿着盘面绕的「物质」。残影粒子负责“掉”，
         它们负责“转” —— 静止时画面里真正看得见的运动来自这一层 */
      streams.length = 0;
      var ns = Math.round(clamp((W * H) / 9000, 30, 150));
      for (var j = 0; j < ns; j++) streams.push(spawnStream({}));
      if (!glowSpr) {
        glowSpr = [makeGlow("212,228,244"), makeGlow("156,198,226"), makeGlow("226,200,172")];
      }
      conicAt = -1e9;
    }

    function spawnStream(p) {
      var rn = 1.28 + Math.pow(Math.random(), 0.85) * 2.05;
      p.r = HR * rn;
      p.a = Math.random() * TAU;
      p.plane = 0.30 + Math.random() * 0.10;
      p.lift = (Math.random() - 0.5) * HR * 0.20;
      p.size = 0.65 + Math.random() * 1.15;
      p.alpha = 0.04 + Math.random() * 0.075;
      p.sp = 0.62 + Math.random() * 0.72;
      p.ph = Math.random() * TAU;
      p.tone = Math.random() < 0.2 ? 2 : (Math.random() < 0.42 ? 1 : 0);
      return p;
    }

    /* 坠入时贴着视界黑边掠过的一圈切向细痕（被透镜拉长的星光）。
       数量和亮度都压得很低：它们只是亮环上的一点粗细变化，
       多了就成了一圈白色划痕（v43 被否过的那种） */
    var lensStreaks = [];
    for (var ls = 0; ls < 9; ls++) {
      lensStreaks.push({ a: Math.random() * TAU, o: (Math.random() - 0.5) * 0.05, l: 0.04 + Math.random() * 0.1, al: 0.25 + Math.random() * 0.45 });
    }

    /* 一圈很细的亮环：辉光 + 中等 + 实边三层叠出来，不加 blur（画布 blur 每帧代价太大）。
       迎面转来的那一侧（左）更亮 —— 多普勒增亮，Gargantua 左亮右暗的来历。
       亮度随角度的变化交给锥形渐变，整圈一笔画完：以前按 40 段分别描，
       段与段的圆头叠在一起，慢放里是一圈等距的亮珠，像串起来的珠子。
       v52：三层扩成四层、并随坠入速度整体加宽 —— 一条 1.1px 的纯白实线
       在慢放里是矢量描边，不是光。现在最宽的晕有 10% 半径，最细的芯才 1px，
       亮度从芯向外连续衰减；blur 越高整组越宽，用宽度模拟径向运动模糊。 */
    function ring(c, rad, alpha, blur) {
      if (alpha <= 0.004 || rad <= 0) return;
      var i, N = 24, st = [];
      for (i = 0; i <= N; i++) {
        st.push(Math.min(1, alpha * (1 - 0.62 * Math.cos(i / N * TAU))));
      }
      var sp = 1 + (blur || 0) * 1.8;
      /* 最外那层氛围光改用 shadowBlur 画：宽笔触的 alpha 是平的，落在
         盘面暗侧就是一圈灰带（1920 慢放里像给黑盘描了个投影）；阴影是
         高斯衰减，边缘没有台阶，才像光散进黑暗里。 */
      c.save();
      c.beginPath(); c.arc(CX, CY, rad, 0, TAU);
      c.lineWidth = 2;
      c.strokeStyle = "rgba(214,234,255,0.14)";
      c.shadowColor = "rgba(190,222,250,0.52)";
      c.shadowBlur = Math.max(10, rad * 0.070) * sp * dpr;
      c.stroke();
      c.strokeStyle = "rgba(206,228,252,0.055)";
      c.shadowColor = "rgba(178,212,246,0.38)";
      c.shadowBlur = Math.max(22, rad * 0.150) * sp * dpr;
      c.stroke();
      c.restore();
      var layers = [
        /* 12% 这一层不再跟着 blur 一起涨到一百多像素 —— 它的 alpha 是平的，
           一宽就是一条灰带；宽的那部分交给上面的 shadowBlur 去衰减 */
        [0.090, Math.max(5, rad * 0.038) * (1 + (blur || 0) * 0.55)],
        [0.260, 3.4 * sp],
        [0.550, 1.2 + 1.8 * (blur || 0)]
      ];
      for (var L = 0; L < layers.length; L++) {
        var ga = layers[L][0];
        if (c.createConicGradient) {
          var g = c.createConicGradient(0, CX, CY);
          for (i = 0; i <= N; i++) {
            g.addColorStop(i / N, "rgba(226,243,255," + Math.min(1, st[i] * ga).toFixed(3) + ")");
          }
          c.strokeStyle = g;
        } else {
          /* 老浏览器没有锥形渐变：退回整圈同亮度的一笔 */
          c.strokeStyle = "rgba(226,243,255," + Math.min(1, alpha * 0.75 * ga).toFixed(3) + ")";
        }
        c.lineWidth = layers[L][1];
        c.beginPath(); c.arc(CX, CY, rad, 0, TAU); c.stroke();
      }
    }

    function streaks(rad, alpha) {
      if (alpha <= 0.004) return;
      for (var i = 0; i < lensStreaks.length; i++) {
        var s = lensStreaks[i];
        lctx.strokeStyle = "rgba(214,238,255," + (alpha * 0.5 * s.al).toFixed(3) + ")";
        lctx.lineWidth = 0.9;
        lctx.beginPath();
        lctx.arc(CX, CY, rad * (1 + s.o), s.a - s.l * 0.5, s.a + s.l * 0.5);
        lctx.stroke();
      }
    }

    /* ---------- 实时光子环 ----------
       贴图里的光子环是一团柔光，放大到 1440 之后内缘是糊的 —— 静止时整颗洞
       像一张被插值过的壁纸。v57 在这里补一条真正在算的边：
       - 多普勒：左侧 195° 附近最亮（贴图实测光子环在 150–240° 最实），右侧退成一线；
       - 呼吸：两个慢波叠在整圈亮度上，起伏不到 7%，看不出循环；
       - 热点：一枚沿环慢速绕行的亮斑（真实黑洞的 hot spot），带三层宽度的尾；
       - 回波：1.045R 再补一条极淡的细线，读成光子球而不是描边。
       它画在星尘画布上（贴图之上、内容之下），几何吃同一份 CX/CY/HR/zoom/parallax。 */
    function ringGrad() {
      /* 渐变以 0–1 的亮度存，实际强度交给 globalAlpha：
         一圈 49 个色标的 conic 每帧重造太贵，这里 7Hz 重烘一次，够用 */
      var now = tNow;
      if (conicG && now - conicAt < 0.14) return conicG;
      conicAt = now;
      if (!ctx.createConicGradient) { conicG = null; return null; }
      var g = ctx.createConicGradient(0, CX + parX, CY + parY);
      for (var i = 0; i <= 48; i++) {
        var th = i / 48 * TAU;
        /* 多普勒只给左侧一段（±65°）：贴图里光子环最实的是 150–240°，
           顶部和右侧本来就该交给贴图自己的柔光。整圈都描亮就成了 UI 圆环 */
        var raw = Math.max(0, Math.cos((th - 3.40) * 1.30));
        var dopp = Math.pow(raw, 1.5);
        var b = 0.025 + 0.975 * dopp;
        b *= 1 + 0.10 * Math.sin(th * 2 + tNow * 0.13) + 0.06 * Math.sin(th * 3 - tNow * 0.085);
        if (b < 0) b = 0;
        if (b > 1.2) b = 1.2;
        g.addColorStop(i / 48, "rgba(214,236,255," + b.toFixed(3) + ")");
      }
      conicG = g;
      return g;
    }

    /* 环不是几何圆：半径上叠两条极轻的低频起伏（0.3% 级，1px 上下），
       贴图里的光子环本来就不正，画成正圆会读成 UI 描边 */
    function ringPath(cx, cy, R) {
      ctx.beginPath();
      for (var i = 0; i <= 96; i++) {
        var th = i / 96 * TAU;
        var rr = R * (1 + 0.0032 * Math.sin(th * 3 + 1.15) +
          0.0018 * Math.sin(th * 7 - 0.6 + tNow * 0.05));
        var x = cx + Math.cos(th) * rr, y = cy + Math.sin(th) * rr;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
    }

    function drawHorizon() {
      if (!HR || HR < 8) return;
      var yv = (window.scrollY || window.pageYOffset || 0) / vh;
      if (yv > 1.9) return;
      var k = 1 + eatNow * 0.05 + swallowNow * 0.03 + kickNow * 0.012 + searNow * 0.022;
      var R = HR * k * cam.zoom;
      /* 环压在贴图光子环的内缘（贴图实测亮带在 1.03–1.13R）：
         画在 1.0R 会在亮带里面再套一个小圈，读成「在照片上描了个圆」 */
      R *= 1.042;
      var cx = CX + parX, cy = CY + parY;
      /* 作品页落位后洞退成背景：环收一档，不再和标题抢；
         潮汐过渡的前半段交给 opening.js 的环，这里让位，末段再淡回来 */
      var base = 0.50 + Math.min(0.45, boost * 0.30);
      base *= 1 - 0.35 * smoothstep(0.92, 1.06, yv);
      if (docEl.classList.contains("tidal-active")) {
        var tp = typeof window.__PV_TIDAL_P === "number" ? window.__PV_TIDAL_P : 0;
        base *= 0.14 + 0.86 * smoothstep(0.72, 0.96, tp);
      }
      base *= 0.94 + 0.06 * Math.sin(tNow * 0.42);
      if (base <= 0.02) return;
      if (!ringLive) { ringLive = true; docEl.classList.add("horizon-live"); }

      /* 贴着环的窄辉光：只铺到 1.3R，绝不再做成一颗奶白球 */
      var halo = ctx.createRadialGradient(cx, cy, R * 0.985, cx, cy, R * 1.30);
      halo.addColorStop(0, "rgba(188,220,250," + (0.085 * base).toFixed(3) + ")");
      halo.addColorStop(0.30, "rgba(160,200,240," + (0.030 * base).toFixed(3) + ")");
      halo.addColorStop(1, "rgba(140,180,220,0)");
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.30, 0, TAU); ctx.fill();

      /* 实边：两层同半径、不同宽度，芯锐、外柔。
         亮度交给 globalAlpha，渐变对象 7Hz 复用 */
      var rg = ringGrad();
      ctx.strokeStyle = rg || "rgba(214,236,255,0.75)";
      ctx.globalAlpha = 0.17 * base;
      ctx.lineWidth = 3.4;
      ringPath(cx, cy, R);
      ctx.stroke();
      ctx.globalAlpha = 0.60 * base;
      ctx.lineWidth = 0.95;
      ringPath(cx, cy, R);
      ctx.stroke();
      ctx.globalAlpha = 1;

      /* 热点：绕环一圈 ~40s，只在受光侧亮；三层宽度叠出尾巴，
         再补一颗贴着环的柔光核 —— 读成“一勺被甩亮的物质”，不是加粗的弧 */
      var ha = 1.1 + tNow * 0.155;
      var hdopp = 0.30 + 0.70 * Math.max(0, Math.cos((ha - 3.40) * 1.30));
      var hpx = cx + Math.cos(ha) * R, hpy = cy + Math.sin(ha) * R;
      var hsz = R * 0.20;
      if (glowSpr) {
        ctx.globalAlpha = Math.min(0.55, 0.48 * base * hdopp);
        ctx.drawImage(glowSpr[0], hpx - hsz * 0.5, hpy - hsz * 0.5, hsz, hsz);
        ctx.globalAlpha = 1;
      }
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgb(226,244,255)";
      var spans = [0.10, 0.30, 0.85], als = [0.50, 0.17, 0.04], wds = [1.5, 3.2, 6.5];
      for (var j = 0; j < 3; j++) {
        ctx.globalAlpha = als[j] * base * hdopp;
        ctx.lineWidth = wds[j];
        ctx.beginPath();
        ctx.arc(cx, cy, R, ha - spans[j] * 0.5, ha + spans[j] * 0.5);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.lineCap = "butt";
    }

    /* 盘面流丝 */
    function drawStreams(mul) {
      var i;
      for (i = 0; i < streams.length; i++) {
        var s = streams[i];
        var rn = s.r / HR;
        var fade = smoothstep(1.16, 1.40, rn) * (1 - smoothstep(3.05, 3.60, rn));
        var al = s.alpha * fade * mul;
        if (al < 0.006) continue;
        var w = (0.045 + 0.20 / Math.pow(rn, 1.15)) * s.sp * (1 + boost * 2.4);
        var a0 = s.a - w * 0.42;
        var ca = Math.cos(s.a), sa = Math.sin(s.a);
        var ca0 = Math.cos(a0), sa0 = Math.sin(a0);
        var bx = CX + parX, by = CY + parY + s.lift;
        var x = bx + ca * s.r, y = by + sa * s.r * s.plane;
        var x0 = bx + ca0 * s.r, y0 = by + sa0 * s.r * s.plane;
        /* 视界里面不画：远侧的流丝被洞挡住，近侧的盘面本来就有贴图的亮带。
           少了这一道裁切，黑盘上会浮着一层会动的白点，像坏点 */
        var dx = x - (CX + parX), dy = y - (CY + parY);
        var rim = smoothstep(HR * 0.99, HR * 1.12, Math.sqrt(dx * dx + dy * dy));
        if (rim <= 0.01) continue;
        al *= rim;
        var col = s.tone === 2
          ? "226,200,172"
          : (s.tone === 1 ? "156,198,226" : "212,228,244");
        /* 尾巴用一根实色短线（圆头），头部一颗预烘的软光斑。
           不再 per-stream 造渐变：视觉几乎一样，DPR2 下省掉 144 张/帧 */
        ctx.strokeStyle = "rgba(" + col + "," + (al * 0.45).toFixed(3) + ")";
        ctx.lineWidth = s.size;
        ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x, y); ctx.stroke();
        ctx.lineCap = "butt";
        if (glowSpr) {
          var sz = s.size * 3.4;
          ctx.globalAlpha = Math.min(0.55, al * 1.55);
          ctx.drawImage(glowSpr[s.tone], x - sz * 0.5, y - sz * 0.5, sz, sz);
          ctx.globalAlpha = 1;
        }
      }
    }

    /* 透镜层：每一帧先清空，再按镜头状态决定画哪几样。
       全部用 CSS 像素（画布已按 dpr 缩放），几何与 CSS 里那些 --hx/--hy 元素重合 */
    function drawLens() {
      if (!lctx) return;
      lctx.clearRect(0, 0, W, H);
      var z = cam.zoom, R = HR * z;
      var fx = Math.max(CX, W - CX), fy = Math.max(CY, H - CY);
      /* 洞心到最远一角：视界的黑要够到它才算吞掉整屏 */
      var far = Math.sqrt(fx * fx + fy * fy);
      var rad, len;

      /* 坠入的黑盘只在被揭出之前画：揭出开始的那一帧整屏已经由下面那层
         全黑接手（同一色），之后只让全黑的 alpha 退下去 ——
         否则黑盘会一直盖在作品页上，直到演出结束才被硬切掉 */
      if (cam.plunge > 0.001 && cam.black < 0.002) {
        var p = cam.plunge;
        /* 黑盘的扩张也接上速度：旧版 pe=τ^2.6 起手速度为 0，黑盘在
           1240ms 先停半拍再爆开。这里在 0 点留一点初速（约等于贴图边缘
           自身的扩张速度），然后一路加速。 */
        var pe = p * (0.030 + 0.970 * Math.pow(p, 2.05));
        var Rb = R + far * 1.06 * pe;
        var blur = smoothstep(0.16, 0.84, p);

        /* 视界本体：近黑，不是纯 #000 的一块色板；最后 2px 轻收，
           让没有被亮环盖住的那一段边界也不是刀切 */
        var g = lctx.createRadialGradient(CX, CY, Math.max(0, Rb - 2.4), CX, CY, Rb);
        g.addColorStop(0, "#000104");
        g.addColorStop(0.72, "#010307");
        g.addColorStop(1, "rgba(4,8,14,0.96)");
        lctx.fillStyle = g;
        lctx.beginPath(); lctx.arc(CX, CY, Rb, 0, TAU); lctx.fill();

        /* 环只在掠过画面的那一段亮：出画之前就收干净，不在角落留残光 */
        var ra = smoothstep(0, 0.05, p) * (1 - smoothstep(0.5, 0.74, p));
        ring(lctx, Rb, ra, blur);
        streaks(Rb, ra);
      }
      if (cam.black > 0.001) {
        lctx.fillStyle = "rgba(2,3,5," + cam.black.toFixed(3) + ")";
        lctx.fillRect(0, 0, W, H);
      }
    }

    var api = {
      resize: function () {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.width = W + "px";
        canvas.style.height = H + "px";
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (lctx) {
          lcanvas.width = canvas.width;
          lcanvas.height = canvas.height;
          lcanvas.style.width = W + "px";
          lcanvas.style.height = H + "px";
          lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          lctx.lineCap = "round";
        }
        /* 尘埃只铺视界周围一带，远处留给贴图自带的星点，免得两层星互相打架 */
        RMAX = clamp(Math.max(view.hr * 4.6, Math.min(W, H) * 0.55), view.hr * 3, 820);
        build();
      },
      setBoost: function (b) { boostTarget = clamp(b, 0, 2.2); },
      /* 视差：与 --plx/--ply 完全同一份数，光环 / 流丝 / 尘埃都靠它对齐贴图 */
      setParallax: function (x, y) { parX = x || 0; parY = y || 0; },
      /* 外流：镜头往前推时，尘埃从视界向外掠过（越靠外越慢，出不了画）。
         这份运动是「镜头在动」的证据，比拉长拖尾更像在飞。
         负值 = 镜头被甩回去（回滚），尘埃朝洞心收拢 */
      setFlow: function (f) { flowTarget = clamp(f, -1, 1); },
      kick: function (amount) { boostTarget = Math.min(2.2, boostTarget + (amount == null ? 0.85 : amount * 0.8)); },
      burst: function () { boostTarget = Math.min(2.2, boostTarget + 0.45); },
      calm: function () { boostTarget = 0; boost *= 0.25; },
      step: function (dt) {
        /* 加速要快、回落要慢：手一推，尘埃立刻被带起来，松手后余速继续把它往里甩 */
        var k = boostTarget > boost ? 14 : 1.5;
        boost += (boostTarget - boost) * Math.min(1, dt * k);
        boostTarget *= 0.94;
        /* 外流起得比 boost 慢、落得也慢：整趟开屏里它一直很轻 */
        flow += (flowTarget - flow) * Math.min(1, dt * 4.5);

        CX = view.hx; CY = view.hy; HR = view.hr;
        px += (ptx - px) * 0.04;
        py += (pty - py) * 0.04;

        /* 雾流公转：boost（起手 / 吞咽）时被搅快，半径带一点慢呼吸。
           GL 流场活着时雾层已退位（display:none），这里直接跳过；
           reduce-motion 也会走到这里一次 —— 正好落下静态的一帧 */
        if (!glLive) for (var mi = 0; mi < mistEls.length; mi++) {
          var mc = mistCfg[mi];
          mistA[mi] += mc.va * (1 + boost * 1.7) * dt;
          var mR = HR * mc.rw * cam.zoom * (1 + Math.sin(tNow * mc.wf + mc.wp) * 0.055);
          mistEls[mi].style.transform =
            "rotate(" + (mistA[mi] * 57.2958).toFixed(2) + "deg) " +
            "translateX(" + mR.toFixed(1) + "px) scale(" + cam.zoom.toFixed(4) + ")";
        }

        for (var i = 0; i < parts.length; i++) {
          var p = parts[i];
          var rn = Math.max(0.9, p.r / HR);
          /* 越往里越快（1/r 的近似），起手时整体再乘一个加速系数 */
          var vin = (26 + 235 / rn) * (1 + boost * 1.9);
          var va = (0.14 + 0.8 / Math.pow(rn, 1.25)) * (1 + boost * 0.6) * p.sp;
          p.r -= vin * dt;
          p.a += va * dt;
          /* 外流：向外让路，到盘边就停住（不重生，否则会看见尘埃凭空闪现）。
             vr 记的是「净径向速度」，拖尾才不会甩到运动方向前面去。
             负的外流（回滚被甩回去）朝洞心收，越过视界照常重生 */
          var vout = flow > 0.001 ? flow * (140 + 230 * p.sp * 0.5) : (flow < -0.001 ? flow * 110 : 0);
          if (vout > 0) {
            p.r += vout * dt;
            if (p.r > RMAX * 1.02) p.r = RMAX * 1.02;
          } else if (vout < 0) {
            p.r += vout * dt;
          }
          p.vr = vin - vout;
          p.va = va;
          if (p.r <= HR * 1.02) spawn(p, false);
        }

        /* 盘面流丝：只绕不落。角速度按 r^-1.15 差速 ——
           内圈快、外圈慢，整片盘面才有「转」的层次，而不是一张整图在旋 */
        for (var si = 0; si < streams.length; si++) {
          var s = streams[si];
          var srn = Math.max(1.0, s.r / HR);
          var sw = (0.045 + 0.20 / Math.pow(srn, 1.15)) * s.sp * (1 + boost * 2.4);
          s.a += sw * dt;
          /* 一点点径向呼吸：流丝不是钉在轨道上的灯珠 */
          s.r += Math.sin(tNow * 0.11 + s.ph) * HR * 0.006 * dt;
          if (s.r < HR * 1.18) s.r = HR * 1.18;
          if (s.r > HR * 3.50) s.r = HR * 3.50;
        }
      },
      draw: function (ts) {
        tNow = ts * 0.001;
        ctx.clearRect(0, 0, W, H);
        ctx.globalCompositeOperation = "lighter";
        ctx.lineCap = "round";

        var trail = 0.024 + boost * 0.045 + flow * 0.012;
        /* 镜头推近时尘埃整体放大（轨道半径 × zoom），拖尾也随之变长 ——
           镜头离视界越近，这一层就该和贴图一起长大，不然两层星会脱开 */
        var z = cam.zoom;
        for (var i = 0; i < parts.length; i++) {
          var p = parts[i];
          /* 视界外一点点开始隐去：尘埃是「掉进去」的，不是「消失」的 */
          var fade = smoothstep(HR * 1.0, HR * 1.25, p.r);
          if (fade <= 0.01) continue;

          var wob = 1 + Math.sin(tNow * 0.85 * p.sp + p.ph) * 0.045;
          var r = p.r * wob * z;
          var offX = parX - px * 3.0, offY = parY - py * 2.4 + p.lift * z;
          var x = CX + Math.cos(p.a) * r + offX;
          var y = CY + Math.sin(p.a) * r * p.plane + offY;

          /* 拖尾沿流线往回取一段：径向 + 切向，用二次曲线连成弧，
             直线段会被读成划痕，弧才是「绕着走」 */
          var r0 = (p.r + p.vr * trail) * z;
          var a0 = p.a - p.va * trail;
          var am = (p.a + a0) * 0.5, rm = (p.r + r0 / z) * 0.5 * wob * z;
          var x0 = CX + Math.cos(a0) * r0 + offX;
          var y0 = CY + Math.sin(a0) * r0 * p.plane + offY;
          var xm = CX + Math.cos(am) * rm + offX;
          var ym = CY + Math.sin(am) * rm * p.plane + offY;

          var al = p.alpha * fade * (0.7 + boost * 0.45);
          if (al > 0.54) al = 0.54;
          if (al < 0.012) continue;
          /* 视界里面不画：暗盘必须干净。之前靠 p.r 判，但盘面压扁后
             屏幕上已经在洞里了，于是黑盘上浮着一层白点 */
          var pdx = x - (CX + parX), pdy = y - (CY + parY);
          var prim = smoothstep(HR * 0.985, HR * 1.12, Math.sqrt(pdx * pdx + pdy * pdy));
          if (prim <= 0.01) continue;
          al *= prim;

          var col = p.tone === 2
            ? "226,200,172"
            : (p.tone === 1 ? "156,198,226" : "212,228,244");

          /* 长尾只给够快的尘埃；静止时全是很短的点，不会读成划痕 */
          var len = Math.abs(p.vr * trail) + Math.abs(p.r * p.va * trail);
          if (len > 3) {
            var g = ctx.createLinearGradient(x0, y0, x, y);
            g.addColorStop(0, "rgba(" + col + ",0)");
            g.addColorStop(0.55, "rgba(" + col + "," + (al * 0.35).toFixed(3) + ")");
            g.addColorStop(1, "rgba(" + col + "," + al.toFixed(3) + ")");
            ctx.strokeStyle = g;
            ctx.lineWidth = p.size * (0.7 + boost * 0.18);
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.quadraticCurveTo(xm, ym, x, y);
            ctx.stroke();
          }
          ctx.fillStyle = "rgba(" + col + "," + (al * 0.95).toFixed(3) + ")";
          ctx.beginPath();
          ctx.arc(x, y, p.size * 0.6, 0, TAU);
          ctx.fill();
        }

        drawStreams(0.92);
        drawHorizon();

        ctx.globalCompositeOperation = "source-over";
        drawLens();
      }
    };
    return api;
  })();

  /* ================= 二·五、盘面流场（WebGL） =================
     「贴图本身动起来」—— 不再往照片上叠会动的贴纸，而是在采样时平流贴图 UV：
     近洞的雾真的绕着视界漂（切向流 + 盘面带内偏水平）、洞前那坨云真的横穿暗盘，
     吞咽时整片盘面被搅快、往洞里拉。静态 webp 垫底；
     WebGL 可用且贴图能上传时两块画布淡入盖上去：
     底层贴图（.void-backdrop）+ 视界复刻层（.void-eclipse），
     同一份着色器同一套 uniform，遮挡时洞里的物质和底下一起流，不会冻住。
     失败就整层退位，回退到静态贴图 + v49 的雾流（雾层只在退位时显示）。
     UV 平流的映射严格复刻 CSS background 的 cover / 50% 38% / 竖屏 210% 0%，
     洞几何吃同一份 view，画布层挂同类名吃同一套 transform/mask/filter。 */
  var glflow = (function () {
    if (reduceMotion || !stage) return { ok: false, resize: function () {}, render: function () {} };

    var VERT =
      "attribute vec2 a_p;" +
      "varying vec2 v_uv;" +
      "void main(){ v_uv = a_p * 0.5 + 0.5; gl_Position = vec4(a_p, 0.0, 1.0); }";

    var FRAG =
      "#ifdef GL_FRAGMENT_PRECISION_HIGH\n" +
      "precision highp float;\n" +
      "#else\n" +
      "precision mediump float;\n" +
      "#endif\n" +
      "uniform sampler2D u_tex;" +
      "uniform vec2 u_res;" +
      "uniform vec4 u_view;" +
      "uniform vec2 u_hole;" +
      "uniform float u_hr;" +
      "uniform float u_t;" +
      "uniform float u_ag;" +
      /* v51 镜头：u_zoom = 黑洞的放大倍率（镜头在推近），u_beam = 多普勒增亮 */
      "uniform float u_zoom;" +
      "uniform float u_beam;" +
      "varying vec2 v_uv;" +
      "float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }" +
      "float vnoise(vec2 p){" +
      "  vec2 i = floor(p); vec2 f = fract(p);" +
      "  vec2 u = f * f * (3.0 - 2.0 * f);" +
      "  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x)," +
      "             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);" +
      "}" +
      "float fbm(vec2 p){" +
      "  float v = 0.0; float a = 0.5;" +
      "  for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(19.7, 7.3); a *= 0.5; }" +
      "  return v;" +
      "}" +
      "void main() {" +
      /* 镜头推近：屏幕上一点看到的，是洞心那一侧 1/zoom 处的贴图。
         在着色器里改采样点而不是把画布整体 scale —— 画布被放大 2–3 倍是
         把已经渲染好的像素再插值一遍，会多糊一层；直接采样贴图只糊一次 */
      "  vec2 px = u_hole + (vec2(v_uv.x, 1.0 - v_uv.y) * u_res - u_hole) / u_zoom;" +
      "  vec2 d = px - u_hole;" +
      "  float dl = max(length(d), 1.0);" +
      "  float r = dl / u_hr;" +
      "  vec2 dh = d / dl;" +
      "  vec2 tang = vec2(-dh.y, dh.x);" +
      /* 越贴近吸积带（|d.y| 小）越偏水平：带内物质横穿洞前，弧上物质绕洞走 */
      "  float bandness = exp(-abs(d.y) / (u_hr * 0.9));" +
      "  vec2 dir = normalize(mix(tang, vec2(1.0, 0.0), bandness * 0.72));" +
      "  float n1 = fbm(d / (u_hr * 2.4) + vec2(u_t * 0.055, -u_t * 0.045));" +
      "  float n2 = fbm(d / (u_hr * 1.15) + vec2(-u_t * 0.10, u_t * 0.085) + 40.0);" +
      "  float spd = u_hr * (0.06 + 0.30 * u_ag);" +
      /* 两个流动窗口，中间给光子环留保护区（0.96–1.22 HR 纹丝不动）：
         内窗 —— 盘面前的雾（洞里那坨云）沿带向横穿盘面漂移，幅度小；
         外窗 —— 环外的雾沿等半径线绕流，吞咽时自旋加速。
         细亮的环经不起大位移采样（会被搅散成糊弧），让它保持静止、
         靠 CSS brightness 烧起来 —— 「洞没动，动的是周围的物质」才真实；
         也不做径向内流：径向平流会把亮环拽薄、源区抽出一圈暗缝。 */
      "  float wIn = smoothstep(0.30, 0.55, r) * (1.0 - smoothstep(0.88, 0.96, r));" +
      "  float wOut = smoothstep(1.22, 1.50, r) * (1.0 - smoothstep(2.4, 3.4, r));" +
      "  vec2 off = dir * (wOut * spd * (0.55 + 0.85 * n1) * (0.65 + 0.55 * u_ag));" +
      "  off += tang * (wOut * spd * 0.35 * n2 * (1.0 + u_ag * 1.5));" +
      "  off += vec2(1.0, 0.0) * (wIn * spd * (0.35 + 0.55 * n1) * (0.65 + 0.55 * u_ag));" +
      /* v57 潮汐剪切：盘面沿切向极慢地来回错动（±0.02 rad，u_t 相位随半径走），
         像整片气体被潮汐拧了一下又松开。幅度压在 4px 级：
         不拆散贴图上的细丝，只让「静止」这一帧不再是一张照片。
         另加一道双旋臂亮度波 —— 光是活的，盘面就不会读成壁纸。
         角度不调 atan（全屏逐像素太贵）：sin2θ / cos2θ 直接用 nx,ny 展开 */
      "  float nr = max(0.0001, length(d));" +
      "  float nx = d.x / nr, ny = d.y / nr;" +
      "  float tide = 0.020 * sin(u_t * 0.17 - r * 1.55);" +
      "  off += tang * (wOut * u_hr * r * tide);" +
      "  vec2 img = (px + off - u_view.xy) / u_view.zw;" +
      "  vec3 col = texture2D(u_tex, vec2(img.x, 1.0 - img.y)).rgb;" +
      "  col *= 0.985 + 0.05 * n2 * wOut;" +
      "  col += col * (wOut * u_ag * 0.20 * (0.6 + 0.5 * n2));" +
      "  float ph = u_t * 0.14 - r * 2.1;" +
      "  float wave = 2.0 * nx * ny * cos(ph) - (nx * nx - ny * ny) * sin(ph);" +
      "  float wave2 = sin(r * 3.0 - u_t * 0.23);" +
      "  col *= 1.0 + wOut * (0.075 * wave + 0.035 * wave2);" +
      /* 多普勒增亮：迎面转来的那一侧（左侧）更亮、远离的一侧略暗，只落在吸积带上。
         这是真实黑洞盘面「一边比另一边亮」的来历，镜头离得越近越明显 */
      "  float beamSide = clamp(-d.x / (u_hr * 3.2), -1.0, 1.0);" +
      "  float beamBand = exp(-abs(d.y) / (u_hr * 0.75));" +
      "  col *= 1.0 + u_beam * 0.55 * beamSide * beamBand;" +
      "  gl_FragColor = vec4(col, 1.0);" +
      "}";

    var IMG_W = 2048, IMG_H = 1152;
    var dpr = 1, map = [0, 0, IMG_W, IMG_H];
    var layers = [];

    function coverMap(W, H) {
      /* 严格复刻 .void-backdrop 的 background 规则（desktop cover / 50% 38%，
         竖屏 210% auto / 50% 0%），否则画布和垫底的贴图对不上 */
      if (W <= 640) {
        var sw = W * 2.10, sh = sw * IMG_H / IMG_W;
        return [(W - sw) / 2, 0, sw, sh];
      }
      var sc = Math.max(W / IMG_W, H / IMG_H);
      var sw2 = IMG_W * sc, sh2 = IMG_H * sc;
      return [(W - sw2) / 2, (H - sh2) * 0.38, sw2, sh2];
    }

    function makeLayer(canvas, transparent) {
      var gl = canvas.getContext("webgl", { alpha: !!transparent, antialias: false, depth: false, stencil: false })
            || canvas.getContext("experimental-webgl", { alpha: !!transparent, antialias: false, depth: false, stencil: false });
      if (!gl) return null;
      var prog;
      try {
        function sh(type, src) {
          var s = gl.createShader(type);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "compile");
          return s;
        }
        prog = gl.createProgram();
        gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
        gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
      } catch (e) { return null; }
      gl.useProgram(prog);
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, "a_p");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      var U = {
        res: gl.getUniformLocation(prog, "u_res"),
        view: gl.getUniformLocation(prog, "u_view"),
        hole: gl.getUniformLocation(prog, "u_hole"),
        hr: gl.getUniformLocation(prog, "u_hr"),
        t: gl.getUniformLocation(prog, "u_t"),
        ag: gl.getUniformLocation(prog, "u_ag"),
        zoom: gl.getUniformLocation(prog, "u_zoom"),
        beam: gl.getUniformLocation(prog, "u_beam")
      };
      var tex = gl.createTexture();
      return {
        canvas: canvas,
        ready: false,
        load: function (img) {
          try {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            this.ready = true;
          } catch (e) { this.ready = false; }
        },
        draw: function (t, ag, zoom, beam) {
          gl.viewport(0, 0, canvas.width, canvas.height);
          gl.uniform2f(U.res, canvas.width, canvas.height);
          gl.uniform4f(U.view, map[0] * dpr, map[1] * dpr, map[2] * dpr, map[3] * dpr);
          gl.uniform2f(U.hole, view.hx * dpr, view.hy * dpr);
          gl.uniform1f(U.hr, view.hr * dpr);
          gl.uniform1f(U.t, t);
          gl.uniform1f(U.ag, ag);
          gl.uniform1f(U.zoom, zoom || 1);
          gl.uniform1f(U.beam, beam || 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      };
    }

    /* 两块画布都在 index.html 里（.void-hole 内的底层 + 复刻层旁的同位 canvas），
       这里只认领；缺失时兜底创建，保证降级路径完整 */
    var canvasA = document.querySelector(".void-hole canvas.void-backdrop.void-gl");
    if (!canvasA) {
      canvasA = document.createElement("canvas");
      canvasA.className = "void-backdrop void-gl";
      canvasA.setAttribute("aria-hidden", "true");
      (holeRoot || document.body).appendChild(canvasA);
    }
    var canvasB = document.querySelector("canvas.void-eclipse.void-gl");
    if (!canvasB) {
      canvasB = document.createElement("canvas");
      canvasB.className = "void-eclipse void-gl";
      canvasB.setAttribute("aria-hidden", "true");
      var eclipseDiv = document.querySelector(".void-eclipse:not(.void-gl)");
      if (eclipseDiv && eclipseDiv.parentNode) eclipseDiv.parentNode.insertBefore(canvasB, eclipseDiv.nextSibling);
      else document.body.appendChild(canvasB);
    }

    var la = makeLayer(canvasA, false), lb = makeLayer(canvasB, true);
    var ok = !!(la && lb);
    var loaded = false;

    if (ok) {
      var img = new Image();
      img.onload = function () {
        la.load(img);
        lb.load(img);
        if (la.ready && lb.ready) {
          loaded = true;
          /* 画布淡入盖住静态贴图；雾流层退位（运动已经在贴图里） */
          glLive = true;
          docEl.classList.add("gl-live");
          canvasA.classList.add("is-live");
          canvasB.classList.add("is-live");
          /* 第一帧就画：深链直接落在作品页时没有开屏，主循环的 render 又
             按「罩层压满」跳过，画布会一直停在清空后的黑底 —— 洞心被一块
             黑圆盖住，整颗洞暗一半。这里不等 RAF，先把贴图铺上去 */
          la.draw(performance.now() * 0.001, 0, cam.zoom, 0);
        }
      };
      /* base64 内嵌版优先（file:// 下引用本地图片文件会被判跨源，texImage2D 直接拒收）；
         数据文件缺失时退回路径加载（http 环境没有污染问题） */
      img.src = window.VOID_TEX_DATA || "assets/void-vortex-v2.webp";
    }

    return {
      ok: ok,
      resize: function () {
        if (!ok) return;
        /* 2.0 而不是 1.5：流场画布上有 1px 级的光子环细特征，
           采样偏软整颗洞就「糊」，环亮度实测比静态贴图暗 13% */
        dpr = Math.min(window.devicePixelRatio || 1, 2.0);
        var W = window.innerWidth, H = window.innerHeight;
        map = coverMap(W, H);
        var cw = Math.round(W * dpr), ch = Math.round(H * dpr);
        if (canvasA.width !== cw || canvasA.height !== ch) {
          canvasA.width = cw; canvasA.height = ch;
          canvasB.width = cw; canvasB.height = ch;
        }
        /* 改尺寸会把 WebGL 缓冲清成不透明黑；先补一帧，别等下一次 render
           （深链/静止落位时 render 可能整段跳过，黑盘会从洞里透出来） */
        if (loaded) la.draw(performance.now() * 0.001, 0, cam.zoom, 0);
      },
      render: function (t, ag) {
        if (!ok || !loaded) return;
        /* 深底段（罩层压满、复刻层透明）两块画布都不可见，整段跳过；
           全黑期间（作品页即将被揭出来）同理 */
        if (veilNow > 0.97 || cam.black > 0.995) return;
        la.draw(t, ag, cam.zoom, cam.beam);
        /* 复刻层只在遮挡时可见（opacity = shut + swallow·0.15）：
           静止时跳过它，软光栅机器上直接省掉一整块全屏着色 */
        if (shutNow + swallowNow * 0.15 > 0.005) lb.draw(t, ag, cam.zoom, cam.beam);
      }
    };
  })();

  /* 视界的「冲击环」（.void-shock）v51 起不再演出：吞下封面时视界只吃涨一下（kick），
     真正的「事件感」交给坠入时掠过画面的那圈透镜环（field 模块的 drawLens）。
     .void-shock 的元素与样式保留 —— 子页的静态标记仍在用同一套类名。 */

  /* 封面越过地平线的那一下：光子环「烧」一下 —— 350ms 内起、落，
     只用现有的 1px 细环，不新建任何圆形几何。
     试过另做一个从 1.9 倍往回收的塌缩环，在截图里读起来就是一个悬浮的
     靶圈（又多一层圆圈），所以改成让地平线自己反应 */

  /* 回滚（out）时边缘压下来的一记暗闪：只动一整层的透明度，几何在 CSS 里画死。
     开屏（in）不再用它 —— 「隧道压暗」是超空间的语法，不是坠向视界的 */
  var rushEl = document.querySelector(".void-rush");
  var rushCur = -1;
  function setRush(v) {
    if (!rushEl) return;
    v = Math.round(clamp(v, 0, 1) * 1000) / 1000;
    if (v !== rushCur) { rushCur = v; rushEl.style.opacity = v; }
  }

  /* 起手就给一下反馈：滚轮刚动，视界先亮、粒子先被带起来，内容随后才被拽走 */
  function kickHole(power) {
    kickNow = Math.min(1.4, kickNow + power);
    field.kick(power);
  }

  /* ================= 三、单一 rAF 主循环 ================= */
  var running = false, rafId = 0, lastTs = 0, lastY = 0, vel = 0, lastSp = -1;

  function updateChrome(y) {
    var max = docEl.scrollHeight - window.innerHeight;
    var sp = max > 0 ? clamp01(y / max) : 0;
    if (Math.abs(sp - lastSp) > 0.0006) {
      lastSp = sp;
      (header || docEl).style.setProperty("--sp", sp.toFixed(4));
    }
    if (header) {
      var scrolled = y > 8;
      if (scrolled !== header.__sc) {
        header.__sc = scrolled;
        header.classList.toggle("is-scrolled", scrolled);
      }
    }
    updateSpyAt(y);
  }

  /* Dock 的高亮不再是一块「忽然换位置的底色」：白胶囊是一个独立的元素，
     位置由这里量出来写进 --pill-x / --pill-w，CSS 只负责把它平滑推过去。 */
  var dockEl = document.querySelector(".dock");
  var settleIdx = -2;
  var lastSpyDock = -2;
  function syncDockPill() {
    if (!dockEl) return;
    var on = dockEl.querySelector("[data-goto].is-active");
    if (!on) {
      dockEl.classList.remove("has-pill");
      return;
    }
    var db = dockEl.getBoundingClientRect(), bb = on.getBoundingClientRect();
    dockEl.style.setProperty("--pill-x", (bb.left - db.left).toFixed(1) + "px");
    dockEl.style.setProperty("--pill-y", (bb.top - db.top).toFixed(1) + "px");
    dockEl.style.setProperty("--pill-w", bb.width.toFixed(1) + "px");
    dockEl.style.setProperty("--pill-h", bb.height.toFixed(1) + "px");
    dockEl.classList.add("has-pill");
  }

  function updateSpy(y) {
    if (spyIndex < 0 || spyIndex === lastSpyDock) return;
    lastSpyDock = spyIndex;
    var docks = document.querySelectorAll(".dock [data-goto]");
    /* 按场景自己的 id 去对 dock 的 data-spy，而不是写死「第几屏」：
       作品收成一屏以后屏数是会变的，写死索引会让「答疑」错亮到作品上。
       页脚的 id（about）不对应任何分区，所以结尾自然不亮 */
    var curScene = sceneEls[spyIndex];
    var id = curScene ? (curScene.id || "") : "";
    for (var i = 0; i < docks.length; i++) {
      var on = docks[i].getAttribute("data-spy") === id;
      docks[i].classList.toggle("is-active", on);
      if (on) docks[i].setAttribute("aria-current", "true");
      else docks[i].removeAttribute("aria-current");
    }
    var rail = document.querySelectorAll(".void-rail [data-goto]");
    for (var j = 0; j < rail.length; j++) {
      var onR = parseInt(rail[j].getAttribute("data-goto"), 10) === spyIndex;
      rail[j].classList.toggle("is-active", onR);
    }
    /* 落位：这一屏真正停稳时给内容一下极轻的「压实」。
       只切一个类，几何由 CSS 的 scale 属性做 —— 不碰 transform，
       不会和逐帧写入的吸入位移打架 */
    if (spyIndex !== settleIdx) {
      settleIdx = spyIndex;
      for (var k = 0; k < N; k++) {
        if (sceneEls[k]) sceneEls[k].classList.toggle("is-settled", k === spyIndex);
      }
    }
    /* 第一帧之后再开过渡，避免加载时胶囊从左边「飞」过来 */
    if (dockEl && !dockEl.__pillReady) {
      dockEl.__pillReady = true;
      syncDockPill();
      requestAnimationFrame(function () { dockEl.classList.add("pill-anim"); });
    } else {
      syncDockPill();
    }
  }

  function loop(ts) {
    if (!running) return;
    rafId = requestAnimationFrame(loop);

    /* 潮汐过场（首屏 ↔ 作品页）整屏由 opening.js 接管：
       这一层如果在同一帧里再写一遍首屏样式、再画两张 GL，
       等于每帧做两套；2.5K / 1.5x 下过场会被压到 30fps 附近。
       这里让位，恢复时 qReady=false 直接对齐当前滚动位置，不补追赶动画。 */
    if (window.__TIDAL_ACTIVE) {
      lastTs = ts;
      lastY = window.scrollY || 0;
      qReady = false;
      return;
    }

    var dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 1 / 60;
    lastTs = ts;

    /* 开屏演出：位置由时间轴推，不跟滚轮走（v51 重排成一次连续的镜头运动）。
       进（in）—— 封面先一步落进视界，镜头跟着坠进去：
         0 → PLUNGE        镜头朝 Gargantua 推近：黑洞在画面里长大（zoom 1 → 2.2），
                           吸积盘被搅快、迎面的一侧多普勒增亮；
                           封面整块收向洞心、被潮汐拉长，落进视界的部分在光子环里熄灭
         PLUNGE → BLACK    视界的黑从洞口向外吞掉整屏，边缘掠过一圈很细的亮环
         BLACK → REVEAL    全黑（藏在黑里完成：跳到作品页、镜头回到 1 倍、罩层落位）
         REVEAL → 1        把黑退掉，作品页从视界里面被揭出来
       回（out）—— 镜头被甩回去的那一下带一点过冲（黑洞先涨一档再收回原尺寸），
       尘埃朝洞心收拢，封面随滚动从洞里长回来、落位压实。 */
    var rushV = 0, flowV = 0;
    if (intro.state === "running") {
      /* 阻尼只负责把一格格滚轮 / 一段段触控抹顺；it 的终点由输入累计量
         决定，不自己往前跑。停手 → it 收敛到 target 就停住。 */
      var ease = 1 - Math.pow(0.0009, dt);
      intro.it += (intro.target - intro.it) * ease;
      if (Math.abs(intro.target - intro.it) < 0.001) intro.it = intro.target;
      var it = clamp(intro.it, 0, 1);

      if (intro.phase === "out") {
        /* 回（out）：作品页被拽下去、封面从洞口长回来。
           这条轴和「进」分开 —— 进是坠进去，回是从洞里长回来，
           不是同一段时间倒放（倒放会让黑盘在作品页后面涨到 2.3 倍）。 */
        /* 作品页在回轴的前 36% 里让开：它先走，封面再长回来，
           两层不会在同一块亮环上叠着。 */
        var pullT = Math.min(it / INTRO_OUT_PULL, 1);
        var pe2 = pullT * pullT * (3 - 2 * pullT);
        var outY = Math.round(intro.y0 * (1 - pe2));
        if (Math.abs((window.scrollY || 0) - outY) > 1) window.scrollTo(0, outY);

        var gt = clamp((it - 0.03) / (INTRO_OUT_GROW - 0.03), 0, 1);
        var ge2 = gt * gt * (3 - 2 * gt);
        introP = intro.p0 * (1 - ge2);

        /* 被甩回去的过冲：黑洞先涨到 1.09 倍再收回原尺寸 */
        var upT = 1 - Math.pow(1 - clamp(it / 0.22, 0, 1), 3);
        cam.zoom = 1 + 0.09 * upT * (1 - smoothstep(0.22, 0.86, it));
        cam.blot = 0; cam.beam = 0; cam.plunge = 0; cam.black = 0;

        flowV = -0.5 * (1 - smoothstep(0, 0.6, it));

        /* 回滚的暗闪：跟着「被甩回顶上」走，不单独炸一下 */
        var outT = clamp(it / 0.40, 0, 1);
        rushV = smoothstep(0, 0.18, outT) * (1 - smoothstep(0.18, 0.86, outT)) * 0.55;

        /* 光子环跟着封面长大走，等作品页已经让开才亮 */
        setFlare(ge2 < 0.50
          ? smoothstep(0, 0.45, ge2)
          : 1 - smoothstep(0.55, 0.98, ge2));

        if (!intro.landed && introP <= 0.03) { intro.landed = 1; landHero(); }

        if (it >= 0.98 && intro.target >= 0.98) {
          /* 回到首屏：尾部早一点收，滚轮少一格也能落回导航 */
          intro.state = "idle";
          intro.phase = "in";
          intro.it = 0;
          intro.target = 0;
          intro.pageOn = 0;
          introP = -1;
          camReset();
          setFlare(0);
          window.scrollTo(0, 0);
          vel = 0;
          field.calm();
          docEl.classList.remove("intro-run");
          docEl.classList.remove("intro-in");
          intro.chromeHidden = 0;
          if (dockEl) dockEl.classList.add("pill-anim");
        } else if (it <= 0.005 && intro.target <= 0.005) {
          /* 又滚回作品页：停在作品页顶上，交还滚动 */
          intro.state = "done";
          intro.phase = "in";
          intro.it = 1;
          intro.target = 1;
          intro.pageOn = 1;
          introP = -1;
          camReset();
          setFlare(0);
          window.scrollTo(0, Math.round(intro.y0));
          vel = 0;
          field.calm();
          docEl.classList.remove("intro-run");
          docEl.classList.remove("intro-in");
          intro.chromeHidden = 0;
          if (dockEl) dockEl.classList.add("pill-anim");
        }
      } else {
        /* 进（in）：首屏被吸进视界，作品页从黑里揭出来。
           页面只在 BLACK 之前钉首屏、之后钉作品页；换页藏在全黑里。
           往回滚时，如果作品页已经翻上来，输入那边会先切到回（out）轴，
           不会把这条「坠入」倒着放。 */
        if (it >= INTRO_BLACK) intro.pageOn = 1;
        var py = intro.pageOn ? vh : 0;
        if (Math.abs((window.scrollY || 0) - py) > 1) window.scrollTo(0, py);
        if (it <= 0.001) intro.pageOn = 0;

        /* 页眉 / 导轨：镜头一开始就往后退，等黑盘扫过来时已经不在。
           这里按 it 的门限切类，不按时间；反向滚回去会自动长回来。 */
        var hideChrome = it > 0.20 && it < 0.985;
        if (hideChrome !== (intro.chromeHidden === 1)) {
          intro.chromeHidden = hideChrome ? 1 : 0;
          docEl.classList.toggle("intro-in", hideChrome);
        }

        /* 封面落进视界的进度：起手一小段几乎不动（先让镜头动），随后一路加速 */
        introP = trackS(it, [
          [0, 0], [0.05, 0.004], [0.16, 0.03], [0.28, 0.10], [0.40, 0.24], [0.50, 0.44],
          [0.58, 0.66], [0.66, 0.88], [INTRO_ABSORB_END, 1], [1, 1]
        ]);

        /* 坠入：视界的黑向外扩张（先算出来，镜头末段也要吃这一份）。
           过了 BLACK 就把 plunge 归零 —— 黑盘已经由全黑遮罩接手，
           否则揭出到尾段（black < 0.002）时黑盘会重新画出来，
           画面在快亮透时又拍回一格全黑。 */
        var pl = clamp((it - INTRO_PLUNGE) / (INTRO_BLACK - INTRO_PLUNGE), 0, 1);
        cam.plunge = it < INTRO_BLACK ? pl : 0;

        /* 镜头：推近（先慢后快）→ 坠入时继续加速 → 全黑里回到 1 倍（藏在黑里） */
        var za = smoothstep(0, 0.10, it) * 0.035;
        var zb = Math.pow(clamp((it - 0.08) / (INTRO_PLUNGE - 0.08), 0, 1), 2.0) * 1.15;
        /* 末段（PLUNGE→BLACK）用 Hermite 接上 zb 的收尾斜率。
           旧版 zc 是 τ^1.7：在折点处速度从 4.26/it 直接掉到 0 ——
           坠落刚要开始，镜头先「顿」一下再重新加速，这是整段最硬的一处折线。
           现在起点斜率 = zb 在 PLUNGE 的斜率（0.596/τ），终点保留原曲线的收尾速度，
           全程只加速、不顿。 */
        var tp = pl;
        var h10 = tp * (1 - tp) * (1 - tp);
        var h01 = tp * tp * (3 - 2 * tp);
        var h11 = tp * tp * (tp - 1);
        var zc = h10 * 0.596 + h01 * 1.5 + h11 * 2.55;
        var zBack = smoothstep(INTRO_BLACK, INTRO_REVEAL, it);
        /* 黑盘向外扫的同时，贴图本身也再压近一点：盘面跟着往外涨，
           读起来才是镜头在坠，而不是一张不动的照片上盖了一个圆 */
        var zPlunge = Math.pow(pl, 1.6) * 0.42;
        cam.zoom = (1 + za + zb + zc + zPlunge) * (1 - zBack) + zBack;
        /* 视界遮挡从洞心向外铺开（封面落进去的部分从这里熄灭） */
        cam.blot = smoothstep(0.02, 0.30, it);
        /* 多普勒增亮：随镜头推进出现（左半边先亮），一路亮到被黑吞掉之前 */
        cam.beam = smoothstep(0.06, 0.56, it) *
          (1 - smoothstep(INTRO_BLACK - 0.045, INTRO_BLACK, it));
        /* 全黑的退场：BLACK→REVEAL 由这层黑自己按住，再用 smoothstep 揭开。
           黑盘在 BLACK 已经归零，这一段如果没有黑罩就会露出作品页 + 吸积盘。 */
        var bx = clamp((it - INTRO_REVEAL) / (0.985 - INTRO_REVEAL), 0, 1);
        cam.black = it < INTRO_BLACK ? 0 :
          (it < INTRO_REVEAL ? 1 : 1 - bx * bx * (3 - 2 * bx));

        /* 封面越过地平线：光子环烧一下，只放一次；滚回起手段再重置，
           下一次往下滚还会再烧。 */
        if (it < 0.30) { intro.sear = 0; intro.gulped = 0; }
        if (!intro.sear && introP >= 0.5) intro.sear = ts;
        if (!intro.gulped && introP >= 0.5) { intro.gulped = 1; kickHole(0.9); }
        var sear = 0;
        if (intro.sear) {
          var sk = (ts - intro.sear) / 340;
          if (sk < 1) sear = Math.pow(1 - sk, 1.9);
        }
        setFlare(sear * 0.5);

        /* 尘埃向外掠过：前半段是「镜头向前推」的外流，坠入段再叠一档「视界掠过」 */
        flowV = clamp((it - 0.10) / 0.5, 0, 1) *
          (1 - smoothstep(INTRO_PLUNGE, INTRO_PLUNGE + 0.05, it)) * 0.6 +
          cam.plunge * 0.62;

        /* 作品页的落位只在「揭出」那一段挂一次；滚回去先摘掉，
           否则下一次往下滚时正文还停在动画的最后一帧。 */
        if (it >= INTRO_REVEAL && !intro.arrived) {
          intro.arrived = 1;
          arriveWorks();
        } else if (it < INTRO_REVEAL - 0.02 && intro.arrived) {
          intro.arrived = 0;
          clearArrive();
        }

        /* 两端收场：it 真正到 0 / 1 才交还滚动，半路停住就是停在半路 */
        if (it >= 0.995 && intro.target >= 0.995) {
          intro.state = "done";
          intro.phase = "in";
          intro.it = 1;
          intro.target = 1;
          intro.pageOn = 1;
          introP = -1;
          camReset();
          setFlare(0);
          window.scrollTo(0, vh);
          vel = 0;
          field.calm();
          docEl.classList.remove("intro-run");
          docEl.classList.remove("intro-in");
          intro.chromeHidden = 0;
          if (dockEl) dockEl.classList.add("pill-anim");
        } else if (it <= 0.005 && intro.target <= 0.005) {
          intro.state = "idle";
          intro.phase = "in";
          intro.it = 0;
          intro.target = 0;
          intro.pageOn = 0;
          introP = -1;
          camReset();
          setFlare(0);
          window.scrollTo(0, 0);
          vel = 0;
          field.calm();
          docEl.classList.remove("intro-run");
          docEl.classList.remove("intro-in");
          intro.chromeHidden = 0;
          if (dockEl) dockEl.classList.add("pill-anim");
        }
      }
    }
    setRush(rushV);
    field.setFlow(flowV);

    var y = window.scrollY || window.pageYOffset || 0;
    if (intro.state === "done" && y <= 1) intro.state = "idle";
    /* 从导航直接落到作品段（没演过开屏）也要能「回」：到了这一带就当成封面已经在洞里 */
    else if (intro.state === "idle" && y >= vh * 0.85) intro.state = "done";
    var dv = y - lastY;
    lastY = y;
    vel = vel * 0.86 + Math.min(Math.abs(dv), vh * 0.5) * 0.14;

    if (!reduceMotion && stage) renderFree(y, intro.state === "running" ? introP : -1);
    /* 减少动态效果时首屏不钉住也不吸，但罩层照旧：滚过一屏后整页退进深底，
       否则答疑的字会压在光子环上（子页没有场景栈，这里不掺和） */
    else if (reduceMotion && stage && veilEl) {
      var rv = clamp((y / vh - 0.55) / 0.45, 0, 1) * 0.985;
      var rs = rv.toFixed(3);
      if (veilEl.__v !== rs) { veilEl.__v = rs; veilEl.style.setProperty("--veil", rs); }
    }

    /* 流光粒子已撤（v51）：吞咽段不再从内容中心炸粒子，见 field 模块开头的说明 */

    /* 起手的那一下（kick）先衰减，再和「正在被吞」叠在一起驱动视界 */
    kickNow *= Math.pow(0.02, dt);
    if (kickNow < 0.002) kickNow = 0;
    docEl.style.setProperty("--kick", kickNow.toFixed(3));

    /* 演出期间不吃「滚动速度」这一份加速：scrollTo 推得快，会把尘埃甩成
       满屏的白划痕；开屏要的是缓，不是噪。
       吞咽热那一档叠加在末段：尘埃在「东西正掉进去」的时刻被再带起来一拍。
       v52：坠入段再补一档 boost —— 黑盘扫过画面时星尘也被甩起来，
       不然 1240–1520 这 280ms 就是「静止的星空 + 一个变大的圆」 */
    var velBoost = intro.state === "running" ? 0 : clamp(vel / (vh * 0.008), 0, 1.9);
    field.setBoost(velBoost + eatNow * 0.4 + swallowNow * 0.6 + kickNow * 0.42 + searNow * 0.55 + cam.plunge * 1.0);
    field.step(dt);
    field.draw(ts);

    /* 盘面流场：贴图 UV 平流的搅拌量 —— 喂的强度 + 吞咽 + 热 + kick 一锅出。
       静止时 ag≈0，雾仍以基速极慢地漂（图是活的）；吞咽时整片盘面加速内拉。
       v52：坠入段也继续搅 —— 越接近视界，盘面转得越快 */
    glflow.render(ts * 0.001,
      clamp01(feedNow * 0.55 + swallowNow * 0.65 + searNow * 0.9 + kickNow * 0.35 + cam.plunge * 0.8));

    updateChrome(y);
  }

  function start() {
    if (running) return;
    running = true;
    lastTs = 0;
    rafId = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop(); else start();
  });

  /* ================= 三·五、滚动 =================
     改成正常滚动以后，手势累积、逐屏吸附、深链停帧这一整套都不需要了：
     滚轮、触屏、键盘、滚动条全部交还给浏览器，页面不再和手指抢位移。
     这里只剩「跳到哪一段」这一件事 —— 导航按钮、导轨、页脚链接共用它。 */
  var smoothOk = !reduceMotion;

  function scrollToScene(i) {
    i = clamp(i, 0, N - 1);
    var el = sceneEls[i];
    if (!el) return;
    /* 首屏是 fixed 的，视口坐标恒为 0，直接回顶 */
    var top = i === 0 ? 0 :
      el.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);
    window.scrollTo({ top: Math.round(top), behavior: smoothOk ? "smooth" : "auto" });
  }

  /* ================= 四、导航与跳转 ================= */
  var flareCur = -1;
  function setFlare(v) {
    v = clamp(v, 0, 1);
    var s = v.toFixed(3);
    if (flareCur !== s) {
      flareCur = s;
      if (flareEl) flareEl.style.setProperty("--flare", s);
    }
  }

  /* 封面铺满后的那下压实：只挂一个类，几何交给 CSS 的 keyframes */
  function landHero() {
    if (!heroInner || reduceMotion) return;
    heroInner.classList.remove("is-landed");
    void heroInner.offsetWidth;
    heroInner.classList.add("is-landed");
  }
  if (heroInner) {
    heroInner.addEventListener("animationend", function (e) {
      if (e.animationName === "hero-land") heroInner.classList.remove("is-landed");
    });
  }

  /* 作品页从视界里被揭出来的那一下：黑退掉的同时，正文轻轻落上来 ——
     只挂一个类，几何交给 CSS 的 keyframes（translate 用独立属性写，不碰逐帧吸入的 transform） */
  function clearArrive() {
    var el = document.querySelector(".scene--work .scene-body");
    if (el) el.classList.remove("is-arriving");
  }
  function arriveWorks() {
    var el = document.querySelector(".scene--work .scene-body");
    if (!el || reduceMotion) return;
    el.classList.remove("is-arriving");
    void el.offsetWidth;
    el.classList.add("is-arriving");
    el.addEventListener("animationend", function (e) {
      if (e.animationName === "work-arrive") el.classList.remove("is-arriving");
    });
  }

  /* ---------- 首屏 → 作品页的滚动过渡 ----------
     没有计时器：滚轮 / 触屏 / 翻页键把 target 往前推，rAF 只做一点阻尼。
     滚多少走多少，停手就停在半路，反向滚就倒着退。 */
  function flowLocked() {
    return reduceMotion || !stage;
  }

  function beginIn() {
    if (flowLocked()) return;
    intro.state = "running";
    intro.phase = "in";
    intro.it = 0;
    intro.target = 0;
    intro.pageOn = 0;
    intro.landed = 0;
    intro.sear = 0;
    intro.gulped = 0;
    intro.arrived = 0;
    intro.chromeHidden = 0;
    camReset();
    setFlare(0);
    holdHero();
    if (heroInner) heroInner.classList.remove("is-landed");
    clearArrive();
    docEl.classList.add("intro-run");
    docEl.classList.remove("intro-in");
    window.scrollTo(0, 0);
    kickHole(0.35);
  }

  function beginOut() {
    if (flowLocked()) return;
    /* 触发区是作品页顶上那一屏：y0 可能不是整 900，p0 跟着走，
       封面从当前已经被吸进去多少的位置开始长回来。 */
    var y0 = clamp(window.scrollY || 0, 0, vh);
    intro.state = "running";
    intro.phase = "out";
    intro.it = 0;
    intro.target = 0;
    intro.y0 = y0;
    intro.p0 = clamp(y0 / vh, 0, 1);
    intro.pageOn = 1;
    intro.landed = 0;
    intro.sear = 0;
    intro.gulped = 0;
    intro.arrived = 1;
    intro.chromeHidden = 0;
    camReset();
    setFlare(0);
    holdHero();
    if (heroInner) heroInner.classList.remove("is-landed");
    clearArrive();
    docEl.classList.add("intro-run");
    docEl.classList.remove("intro-in");
    window.scrollTo(0, y0);
    /* 回滚时 Dock 由「作品」换回「首页」会闪一下，先摘掉胶囊过渡 */
    if (dockEl && dockEl.classList.contains("pill-anim")) dockEl.classList.remove("pill-anim");
    kickHole(0.3);
  }

  /* 作品页已经翻上来（it 过了 BLACK）时往回滚：不再倒放「坠入」，
     直接把状态收在作品页，再从回（out）轴开始。 */
  function enterOutFromIn() {
    if (Math.abs((window.scrollY || 0) - vh) > 1) window.scrollTo(0, vh);
    beginOut();
  }

  function addFlow(px) {
    if (intro.state !== "running") return;
    var scrub = intro.phase === "out" ? INTRO_SCRUB_OUT : INTRO_SCRUB;
    var amt = px / (vh * scrub);
    /* 回轴的 0 是作品页、1 是首屏：滚轮向上（负）应该把 it 往前推 */
    if (intro.phase === "out") amt = -amt;
    intro.target = clamp(intro.target + amt, 0, 1);
  }

  function nudgeFlow(amount) {
    if (intro.state !== "running") return;
    if (intro.phase === "out") amount = -amount;
    intro.target = clamp(intro.target + amount, 0, 1);
  }

  /* 滚轮 / 触控的统一分流：返回 true 表示这次输入被过渡吃掉。
     进轴：向下推 it；回轴：向上推 it。作品页已经翻上来时向上滚，
     先切到回轴，不把「坠入」倒放。 */
  function flowInput(px) {
    if (intro.state === "running") {
      if (intro.phase === "in" && px < 0 && intro.pageOn) enterOutFromIn();
      addFlow(px);
      return true;
    }
    var y = window.scrollY || 0;
    if (px > 0 && intro.state === "idle" && y <= 1) {
      beginIn();
      addFlow(px);
      return true;
    }
    if (px < 0 && intro.state === "done" && y >= vh * 0.85 && y <= vh * 1.02) {
      beginOut();
      addFlow(px);
      return true;
    }
    return false;
  }

  function jumpTo(i) {
    i = clamp(i, 0, N - 1);
    /* 过渡到一半被点了导航：直接收场，把控制权交给滚动 */
    if (intro.state === "running") {
      intro.state = i > 0 ? "done" : "idle";
      intro.phase = "in";
      intro.it = i > 0 ? 1 : 0;
      intro.target = intro.it;
      intro.pageOn = i > 0 ? 1 : 0;
      introP = -1;
      camReset();
      clearArrive();
      setFlare(0);
      vel = 0;
      field.calm();
      docEl.classList.remove("intro-run");
      docEl.classList.remove("intro-in");
      if (dockEl) dockEl.classList.add("pill-anim");
      if (heroInner) heroInner.classList.remove("is-landed");
    }
    kickHole(0.35);
    scrollToScene(i);
  }

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    var go = t.closest("[data-goto]");
    if (go) {
      e.preventDefault();
      jumpTo(parseInt(go.getAttribute("data-goto"), 10) || 0);
      return;
    }

    var a = t.closest('a[href^="#"]');
    if (!a) return;
    var href = a.getAttribute("href") || "";
    var id = href.slice(1);
    var idx = -1;
    if (id === "" || id === "top") {
      idx = 0;
    } else {
      var target = document.getElementById(id);
      var sc = target ? target.closest(".scene") : null;
      if (sc) idx = sceneEls.indexOf(sc);
    }
    if (idx < 0) return;
    e.preventDefault();
    jumpTo(idx);
  });

  /* ================= 首屏过渡的输入接管 =================
     滚轮 / 触屏 / 翻页键不再「触发一段动画」，而是把 it 往前推：
     一格滚轮走一点，停手就停，反向滚就倒着退。过渡期间页面钉住，
     it 到 0 / 1 才把滚动交还浏览器。 */
  (function bindFlow() {
    if (!stage || reduceMotion || SIGNAL_GATE) return;

    function wheelPx(ev) {
      var d = ev.deltaY;
      if (ev.deltaMode === 1) d *= 16;
      else if (ev.deltaMode === 2) d *= vh;
      return d;
    }

    window.addEventListener("wheel", function (ev) {
      if (reduceMotion) return;
      var d = wheelPx(ev);
      if (!d) return;
      if (flowInput(d) && ev.cancelable) ev.preventDefault();
    }, { passive: false });

    var touchY = null;
    window.addEventListener("touchstart", function (ev) {
      touchY = ev.touches && ev.touches[0] ? ev.touches[0].clientY : null;
    }, { passive: true });
    window.addEventListener("touchmove", function (ev) {
      if (reduceMotion || touchY == null || !ev.touches || !ev.touches[0]) return;
      var nowY = ev.touches[0].clientY;
      var dy = touchY - nowY;
      touchY = nowY;
      if (intro.state !== "running" && Math.abs(dy) <= 8) return;
      if (flowInput(dy * 1.4) && ev.cancelable) ev.preventDefault();
    }, { passive: false });

    window.addEventListener("keydown", function (ev) {
      if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      var t = ev.target;
      if (t && t.closest && t.closest("a,button,summary,input,textarea,select,label")) return;
      var k = ev.key;
      var downKey = k === "ArrowDown" || k === "PageDown" || k === "End" ||
        (k === " " && !ev.shiftKey);
      var upKey = k === "ArrowUp" || k === "PageUp" || (k === " " && ev.shiftKey);
      if (intro.state === "running") {
        if (downKey || upKey || k === "Home" || k === "End") ev.preventDefault();
        if (downKey) nudgeFlow(0.12);
        else if (upKey) nudgeFlow(-0.12);
        else if (k === "Home") intro.target = intro.phase === "out" ? 1 : 0;
        else if (k === "End") intro.target = intro.phase === "out" ? 0 : 1;
        return;
      }
      var y = window.scrollY || 0;
      if (downKey && intro.state === "idle" && y <= 1) {
        ev.preventDefault();
        beginIn();
        nudgeFlow(0.12);
        return;
      }
      if (upKey && intro.state === "done" && y >= vh * 0.85 && y <= vh * 1.02) {
        ev.preventDefault();
        beginOut();
        nudgeFlow(-0.12);
      }
    });
  })();

  function applyHash() {
    var h = (location.hash || "").replace(/^#/, "");
    if (!h) return false;
    var mt = /^t=([\d.]+)$/.exec(h);
    if (mt) {
      var f = parseFloat(mt[1]);
      if (isFinite(f)) {
        window.scrollTo({ top: f * vh, behavior: "instant" });
        return true;
      }
    }
    var el = document.getElementById(h);
    var sc = el ? el.closest(".scene") : null;
    var idx = sc ? sceneEls.indexOf(sc) : -1;
    if (idx > 0) {
      var top = sc.getBoundingClientRect().top + (window.scrollY || 0);
      window.scrollTo({ top: Math.round(top), behavior: "instant" });
      return true;
    }
    return false;
  }

  /* 离开主页去子页时记下深度，回来时还原 */
  (function () {
    var KEY = "sh-return-scroll";
    if (!stage) return;

    var saved = null;
    try { saved = sessionStorage.getItem(KEY); } catch (err) {}

    document.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      var href = a.getAttribute("href") || "";
      if (!/^(tools\/|works\/)/i.test(href)) return;
      try { sessionStorage.setItem(KEY, String(Math.round(window.scrollY))); } catch (err) {}
    }, true);

    window.addEventListener("load", function () {
      if (applyHash()) {
        try { sessionStorage.removeItem(KEY); } catch (err) {}
        return;
      }
      var y = saved === null ? 0 : parseInt(saved, 10);
      try { sessionStorage.removeItem(KEY); } catch (err) {}
      if (y > 0) window.scrollTo({ top: y, behavior: "instant" });
      lastY = window.scrollY;
      lastS = -999;
      if (!reduceMotion) renderFree(lastY);
      else updateChrome(lastY);
    });
  })();

  /* 一屏就是一屏：答疑同时只展开一条。
     两条一起展开，内容会比 100vh 高，而滚动已经交给步进，底下那几行就再也够不到了 */
  (function () {
    var items = document.querySelectorAll(".faq-item");
    for (var i = 0; i < items.length; i++) {
      items[i].addEventListener("toggle", function () {
        if (!this.open) return;
        for (var j = 0; j < items.length; j++) {
          if (items[j] !== this) items[j].open = false;
        }
      });
    }
  })();

  /* 滚动淡入：子页卡片 / 步骤 / 下载卡带 .reveal，进入视口后摘掉隐藏态。
     主站场景由脚本逐帧合成，没有 .reveal 元素，这里是空跑。
     无 IntersectionObserver 或 reduced-motion 时直接全显，不留隐形内容 */
  (function () {
    var reveals = document.querySelectorAll(".reveal");
    if (!reveals.length) return;
    if (reduceMotion || !("IntersectionObserver" in window)) {
      for (var i = 0; i < reveals.length; i++) reveals[i].classList.add("is-visible");
      return;
    }
    var ro = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) {
          en.target.classList.add("is-visible");
          ro.unobserve(en.target);
        }
      });
    }, { threshold: 0.1 });
    for (var j = 0; j < reveals.length; j++) ro.observe(reveals[j]);
  })();

  /* 右侧导轨：悬停时把「这是哪一屏」写出来。
     一列 1px 的刻度在 4K 上几乎点不中，也读不出含义 —— 名字直接从场景的
     data-name 取，不另外维护一份文案 */
  (function () {
    var rail = document.querySelectorAll(".void-rail [data-goto]");
    for (var i = 0; i < rail.length; i++) {
      var idx = parseInt(rail[i].getAttribute("data-goto"), 10);
      var sc = sceneEls[idx];
      if (!sc) continue;
      var nm = sc.getAttribute("data-name") || "";
      if (nm) rail[i].setAttribute("data-tip", nm);
    }
  })();

  /* 指针光斑：卡片内跟着光标走的一小片冷光。
     只写两个自定义属性，由 CSS 画出来，不碰 transform ——
     transform 是逐帧被「吸入」逻辑占用的，混在一起会被每帧覆盖 */
  (function () {
    if (!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches)) return;
    var vs = document.querySelectorAll(".show-visual, .work-card");
    for (var i = 0; i < vs.length; i++) {
      (function (el) {
        el.addEventListener("pointermove", function (e) {
          var r = el.getBoundingClientRect();
          el.style.setProperty("--mx", (((e.clientX - r.left) / r.width) * 100).toFixed(1) + "%");
          el.style.setProperty("--my", (((e.clientY - r.top) / r.height) * 100).toFixed(1) + "%");
        }, { passive: true });
        el.addEventListener("pointerleave", function () {
          el.style.removeProperty("--mx");
          el.style.removeProperty("--my");
        }, { passive: true });
      })(vs[i]);
    }
  })();

  /* ================= 五、尺寸与启动 ================= */
  var resizeTimer = 0;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      measureFlow();
      field.resize();
      glflow.resize();
      syncDockPill();
      /* 视口一变，首屏的支点和一屏的高度都变了，按当前位置重画一帧 */
      lastY = window.scrollY || 0;
      if (!reduceMotion) renderFree(lastY);
      else updateChrome(lastY);
      if (reduceMotion) {
        field.step(1 / 60);
        field.draw(performance.now());
      }
    }, 160);
  }
  window.addEventListener("resize", onResize, { passive: true });

  /* 拆字要在第一次 measure 之前做完：拆完行宽会变，锚点得按拆完的版式量。
     放这里而不是上面，是因为 deform 模块在文件后半段才初始化 */
  if (!reduceMotion && stage) {
    for (var s1 = 0; s1 < N; s1++) deform.split(bodies[s1]);
  }
  measureFlow();
  field.resize();
  glflow.resize();
  lastY = window.scrollY || 0;
  if (!reduceMotion) renderFree(lastY);

  if (reduceMotion) {
    field.step(1 / 60);
    field.draw(performance.now());
    updateChrome(lastY);
  } else {
    start();
  }

  /* 西文字体是后到的（Inter / Plex Mono 都是 woff2）：字体一换，行宽和每个字的
     位置全变，逐字变形按旧坐标算就会偏。加载完再量一次，然后按当前进度重画一帧 */
  if (!reduceMotion && document.fonts && document.fonts.ready && document.fonts.ready.then) {
    document.fonts.ready.then(function () {
      measureFlow();
      syncDockPill();
      lastY = window.scrollY || 0;
      renderFree(lastY);
    });
  }

  /* 指针视差：整颗球最多跟手 6px，只走合成层 */
  (function () {
    if (!holeRoot || reduceMotion) return;
    if (!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches)) return;

    var MAX = 6, tx = 0, ty = 0, cx = 0, cy = 0, raf = 0, idle = 0;

    function flush() {
      /* 写到根节点：视界复刻层（.void-eclipse）是 .void-hole 的兄弟，
         视差必须两边一起动，否则复刻层会比贴图偏几像素、露出一圈缝 */
      docEl.style.setProperty("--plx", cx.toFixed(2) + "px");
      docEl.style.setProperty("--ply", cy.toFixed(2) + "px");
      /* 画布光环与流丝不在 DOM 里，吃不到 CSS 变量，单独推一份 */
      field.setParallax(cx, cy);
    }
    function tick() {
      cx += (tx - cx) * 0.05;
      cy += (ty - cy) * 0.05;
      if (Math.abs(tx - cx) < 0.05 && Math.abs(ty - cy) < 0.05) {
        cx = tx; cy = ty;
        flush();
        raf = 0;
        return;
      }
      flush();
      raf = requestAnimationFrame(tick);
    }
    function aim(e) {
      tx = clamp((e.clientX / window.innerWidth - 0.5) * 2, -1, 1) * MAX;
      ty = clamp((e.clientY / window.innerHeight - 0.5) * 2, -1, 1) * MAX;
      if (!raf) raf = requestAnimationFrame(tick);
      clearTimeout(idle);
      idle = setTimeout(function () { tx = 0; ty = 0; if (!raf) raf = requestAnimationFrame(tick); }, 2200);
    }
    window.addEventListener("pointermove", aim, { passive: true });
    window.addEventListener("blur", function () { tx = 0; ty = 0; if (!raf) raf = requestAnimationFrame(tick); });
  })();

  /* ================= 六、GitHub Releases 自动下载 ================= */
  function formatBytes(bytes) {
    if (!bytes || bytes < 0) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }

  function pickAsset(assets) {
    if (!assets.length) return null;
    var ua = navigator.userAgent.toLowerCase();
    var platform = ua.indexOf("windows") > -1 ? "win" : (ua.indexOf("mac") > -1 ? "mac" : "linux");
    var platformName = {
      win: /\b(?:win(?:32|64)?|windows)\b/i,
      mac: /\b(?:mac(?:os)?|osx|darwin)\b/i,
      linux: /\b(?:linux|appimage|deb)\b/i
    }[platform];
    var strongExt = {
      win: [/\.exe$/i, /\.msi$/i],
      mac: [/\.dmg$/i, /\.pkg$/i],
      linux: [/\.appimage$/i, /\.deb$/i, /\.tar\.gz$/i]
    }[platform];
    var zipExt = /\.zip$/i;
    var matched = assets.filter(function (asset) { return platformName.test(asset.name); });
    var i, j;

    for (i = 0; i < strongExt.length; i++) {
      for (j = 0; j < matched.length; j++) {
        if (strongExt[i].test(matched[j].name)) return matched[j];
      }
    }
    for (j = 0; j < matched.length; j++) {
      if (zipExt.test(matched[j].name)) return matched[j];
    }
    for (i = 0; i < strongExt.length; i++) {
      for (j = 0; j < assets.length; j++) {
        if (strongExt[i].test(assets[j].name)) return assets[j];
      }
    }
    if (assets.length === 1 && zipExt.test(assets[0].name)) return assets[0];
    return null;
  }

  function syncReleases() {
    var cards = document.querySelectorAll("[data-repo]");
    if (!cards.length) return;
    var ua = navigator.userAgent.toLowerCase();
    var currentPlatform = ua.indexOf("windows") > -1 ? "win" : (ua.indexOf("mac") > -1 ? "mac" : "linux");

    cards.forEach(function (card) {
      var repo = card.getAttribute("data-repo");
      var link = card.querySelector("[data-release-link]");
      var versionNode = card.querySelector(".soft-version");
      var statusNode = card.querySelector(".soft-status");
      if (!repo || !link) return;

      if (card.getAttribute("data-soon") === "true") {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
        link.textContent = "即将上线";
        if (statusNode) statusNode.textContent = "即将上线";
        return;
      }

      link.removeAttribute("aria-disabled");

      var fallbackUrl = card.getAttribute("data-asset-url");
      var fallbackSize = card.getAttribute("data-asset-size");
      var fallbackPlatform = card.getAttribute("data-asset-platform");
      if (fallbackUrl && (!fallbackPlatform || fallbackPlatform === currentPlatform)) {
        link.href = fallbackUrl;
        link.textContent = "下载最新版 →";
        if (statusNode && fallbackSize) statusNode.textContent = fallbackSize;
      }

      fetch("https://api.github.com/repos/" + repo + "/releases/latest", {
        headers: { "Accept": "application/vnd.github+json" }
      })
        .then(function (response) {
          if (!response.ok) throw new Error("no release");
          return response.json();
        })
        .then(function (release) {
          var asset = pickAsset(release.assets || []);
          if (versionNode && release.tag_name) versionNode.textContent = release.tag_name;
          if (asset) {
            link.href = asset.browser_download_url;
            link.textContent = "下载最新版 →";
            if (statusNode) statusNode.textContent = formatBytes(asset.size);
          } else {
            link.href = release.html_url;
            link.textContent = "前往下载页 →";
            if (statusNode) statusNode.textContent = "暂无安装包";
          }
        })
        .catch(function () {
          if (!fallbackUrl && statusNode) statusNode.textContent = "等待发布";
        });
    });
  }

  syncReleases();

  var year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

/* ============================================================
   环境音（BGM 铺垫）开关
   ------------------------------------------------------------
   音频本身已离线处理成 -30 LUFS 左右的底噪层，并带 10s 淡入 /
   16s 淡出，这里只管三件事：平滑的音量斜坡、循环、状态记忆。
   自动播放被浏览器拦截时，退化为「第一次交互后淡入」。
   ============================================================ */
(function () {
  "use strict";

  var audio = document.querySelector("[data-bgm]");
  var btn = document.querySelector("[data-bgm-toggle]");
  if (!audio || !btn) return;

  var BASE = 0.58;        // 目标音量：叠上音频本身的 -30 LUFS，整体约 -35 LUFS
  var FADE_IN = 2600;
  var FADE_OUT = 900;
  var KEY = "pv-bgm";

  var want = true;        // 用户意图：是否希望有声音
  var raf = 0;
  var armed = false;

  try {
    if (window.localStorage.getItem(KEY) === "off") want = false;
  } catch (e) {}

  audio.volume = 0;
  audio.loop = true;

  function paint(on) {
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", on ? "关闭环境音" : "开启环境音");
  }

  /* 音量斜坡：smoothstep 缓动，避免线性淡入带来的“推子感” */
  function fade(target, ms, done) {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    var from = audio.volume;
    var t0 = 0;
    function step(t) {
      if (!t0) t0 = t;
      var p = ms <= 0 ? 1 : (t - t0) / ms;
      if (p > 1) p = 1;
      var e = p * p * (3 - 2 * p);
      audio.volume = from + (target - from) * e;
      if (p < 1) {
        raf = requestAnimationFrame(step);
      } else {
        raf = 0;
        if (done) done();
      }
    }
    raf = requestAnimationFrame(step);
  }

  var GESTURES = ["pointerdown", "keydown", "click", "touchstart"];

  function onGesture() {
    stopArm();
    if (want) start();
  }
  function arm() {
    if (armed) return;
    armed = true;
    for (var i = 0; i < GESTURES.length; i++) {
      window.addEventListener(GESTURES[i], onGesture, { passive: true, once: true });
    }
  }
  function stopArm() {
    if (!armed) return;
    armed = false;
    for (var i = 0; i < GESTURES.length; i++) {
      window.removeEventListener(GESTURES[i], onGesture);
    }
  }

  function start() {
    var p = null;
    try { p = audio.play(); } catch (e) { p = null; }

    if (p && typeof p.then === "function") {
      p.then(function () {
        paint(true);
        stopArm();
        fade(BASE, FADE_IN);
      }).catch(function () {
        /* 被自动播放策略拦下：保持界面为「关」，等第一次交互再来 */
        paint(false);
        if (want) arm();
      });
    } else {
      paint(true);
      fade(BASE, FADE_IN);
    }
  }

  function setOn(next) {
    want = !!next;
    try { window.localStorage.setItem(KEY, want ? "on" : "off"); } catch (e) {}
    if (want) {
      start();
    } else {
      paint(false);
      fade(0, FADE_OUT, function () { audio.pause(); });
    }
  }

  btn.addEventListener("click", function () {
    setOn(btn.getAttribute("aria-pressed") !== "true");
  });

  /* 切到后台就收声，回来再淡入：不占音频输出，也不会突然响起 */
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (!audio.paused) fade(0, 400, function () { audio.pause(); });
    } else if (want && audio.paused) {
      start();
    }
  });

  paint(false);
  if (want) start();
})();


