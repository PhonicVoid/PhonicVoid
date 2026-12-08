/* 个人网站交互 —— 无依赖 */
(function () {
  "use strict";

  document.documentElement.classList.add("js-enabled");

  /* 返回时恢复滚动位置：离开主页去子页时记下位置，回来时还原 */
  (function () {
    var KEY = "sh-return-scroll";
    // 只有主页 body 带 id="top"（子页没有），避免子页返回链接覆盖记录
    var isHome = document.body.id === "top";
    if (!isHome) return;

    var saved = null;
    try { saved = sessionStorage.getItem(KEY); } catch (e) {}
    if (saved !== null) {
      try { sessionStorage.removeItem(KEY); } catch (e) {}
      var y = parseInt(saved, 10);
      if (y > 0) {
        window.addEventListener("load", function () {
          requestAnimationFrame(function () {
            window.scrollTo({ top: y, behavior: "instant" });
          });
        });
      }
    }

    // 点击指向子页的链接时记录当前位置（锚点、外链不算）
    document.addEventListener("click", function (e) {
      var a = e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      var href = a.getAttribute("href") || "";
      if (!/^(tools\/|works\/)/i.test(href)) return;
      try { sessionStorage.setItem(KEY, String(Math.round(window.scrollY))); } catch (e) {}
    }, true);
  })();

  /* 顶部滚动进度条（主站与作品子页通用） */
  (function () {
    if (document.getElementById("scrollProgress")) return;
    var bar = document.createElement("div");
    bar.className = "scroll-progress";
    bar.id = "scrollProgress";
    bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(bar);
    var ticking = false;
    var maxScroll = 0;
    function measure() {
      maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    }
    function update() {
      var ratio = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY) / maxScroll) : 0;
      bar.style.transform = "scaleX(" + ratio + ")";
      ticking = false;
    }
    function refresh() {
      measure();
      update();
    }
    window.addEventListener("scroll", function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    window.addEventListener("resize", refresh, { passive: true });
    window.addEventListener("load", refresh, { passive: true });
    refresh();
  })();

  /* 导航下拉：桌面悬停由 CSS 处理；触屏点胶囊展开，再点一次跳转 */
  (function () {
    var groups = document.querySelectorAll(".nav-group");
    if (!groups.length) return;
    var canHover = window.matchMedia("(hover: hover)").matches;

    function closeAll(except) {
      groups.forEach(function (group) {
        if (group === except) return;
        group.classList.remove("is-open");
        var link = group.querySelector(".nav-link");
        if (link) link.setAttribute("aria-expanded", "false");
      });
    }

    groups.forEach(function (group) {
      var link = group.querySelector(".nav-link");
      var menu = group.querySelector(".nav-menu");
      if (!link || !menu) return;

      if (!canHover) {
        // 触屏：第一次点展开菜单并拦住跳转，再点一次才跳区块
        link.addEventListener("click", function (e) {
          var willOpen = !group.classList.contains("is-open");
          closeAll(group);
          group.classList.toggle("is-open", willOpen);
          link.setAttribute("aria-expanded", String(willOpen));
          if (willOpen) e.preventDefault();
        });
      }
      menu.addEventListener("click", function (e) {
        if (e.target.closest("a")) closeAll();
      });
    });

    document.addEventListener("click", function (e) {
      if (!e.target.closest(".nav-group")) closeAll();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeAll();
    });
  })();

  /* 滚动淡入 */
  var reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && reveals.length) {
    var revealObserver = new IntersectionObserver(function (entries, obs) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          obs.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: "0px 0px -30px 0px" });
    reveals.forEach(function (item) { revealObserver.observe(item); });
  } else {
    reveals.forEach(function (item) { item.classList.add("is-visible"); });
  }

  /* 作品筛选：一个列表，按能力显示桌面软件 / 在线工具 */
  (function () {
    var chips = document.querySelectorAll(".filter-chip[data-filter]");
    var cards = document.querySelectorAll(".works-grid .work-card[data-kind]");
    if (!chips.length || !cards.length) return;

    function apply(filter) {
      chips.forEach(function (chip) {
        var active = chip.getAttribute("data-filter") === filter;
        chip.classList.toggle("is-active", active);
        chip.setAttribute("aria-pressed", String(active));
      });
      cards.forEach(function (card) {
        var kinds = (card.getAttribute("data-kind") || "").split(/\s+/);
        card.hidden = filter !== "all" && kinds.indexOf(filter) === -1;
      });
    }

    chips.forEach(function (chip) {
      chip.addEventListener("click", function () {
        apply(chip.getAttribute("data-filter"));
      });
    });

    // 导航直达某张卡片时先恢复完整列表，避免目标卡片正处于被筛掉的状态
    document.querySelectorAll('.nav-menu a[href^="#work-"]').forEach(function (link) {
      link.addEventListener("click", function () { apply("all"); });
    });

    // 兼容旧链接 #tools：进入页面时直接切到在线工具
    if (window.location.hash === "#tools") apply("web");
    window.addEventListener("hashchange", function () {
      if (window.location.hash === "#tools") apply("web");
    });
  })();

  /* 导航高亮：首屏 HOME → 作品区 WORKS（基于滚动位置） */
  (function () {
    var links = {
      home: document.querySelector('.nav-link[href="#top"]'),
      works: document.querySelector('.nav-link[href="#software"]')
    };
    var works = document.getElementById("software");
    if (!links.home || !links.works || !works) return;
    var ticking = false;
    var worksTop = 0;
    function measure() {
      worksTop = works.offsetTop;
    }
    function mark(current) {
      Object.keys(links).forEach(function (key) {
        var link = links[key];
        var active = key === current;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
    }
    function update() {
      var y = window.scrollY + window.innerHeight * 0.5;
      // 区块顶部越过视口中线即视为进入该区块
      mark(y >= worksTop ? "works" : "home");
      ticking = false;
    }
    window.addEventListener("scroll", function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    window.addEventListener("resize", function () { measure(); update(); }, { passive: true });
    measure();
    update();
  })();

  /* 作品卡：跟随指针的高光（仅支持悬停的设备，按帧合并写入） */
  (function () {
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    Array.prototype.forEach.call(document.querySelectorAll(".work-card"), function (card) {
      var frame = 0, clientX = 0, clientY = 0;
      card.addEventListener("pointermove", function (event) {
        clientX = event.clientX;
        clientY = event.clientY;
        if (frame) return;
        frame = requestAnimationFrame(function () {
          frame = 0;
          var rect = card.getBoundingClientRect();
          card.style.setProperty("--mx", (clientX - rect.left) + "px");
          card.style.setProperty("--my", (clientY - rect.top) + "px");
        });
      }, { passive: true });
    });
  })();

  /* GitHub Releases 自动下载：直链兜底 + API 自动升级 */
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

      var soon = card.getAttribute("data-soon");
      if (soon === "true") {
        link.removeAttribute("href");
        link.setAttribute("aria-disabled", "true");
        link.textContent = "即将上线";
        if (statusNode) statusNode.textContent = "即将上线";
        return;
      }

      // 从“即将上线”切回可下载时，恢复按钮语义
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

  /* 年份 */
  var year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();
