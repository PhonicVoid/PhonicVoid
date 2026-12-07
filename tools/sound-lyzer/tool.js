/* SOUND-LYZER WEB —— 浏览器端响度测量，全本地处理 */
(function () {
  "use strict";

  var dropzone = document.getElementById("dropzone");
  var pickBtn = document.getElementById("pickBtn");
  var fileInput = document.getElementById("fileInput");
  var clearBtn = document.getElementById("clearBtn");
  var resultArea = document.getElementById("resultArea");
  var resultList = document.getElementById("resultList");
  var summary = document.getElementById("summary");
  var unsupported = document.getElementById("unsupported");

  var AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) {
    unsupported.hidden = false;
    dropzone.hidden = true;
    return;
  }

  var queue = []; // { id, file, status, result, error }
  var seq = 0;

  /* ---------- 测量核心 ---------- */

  // K-weighting：高通 38Hz + 高频搁架 +4dB @ 1681.97Hz（EBU R128 / BS.1770）
  function applyKWeighting(ctx, buffer) {
    var length = buffer.length;
    var channels = buffer.numberOfChannels;
    var offline = new OfflineAudioContext(channels, length, buffer.sampleRate);
    var src = offline.createBufferSource();
    src.buffer = buffer;

    var hp = offline.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 38;
    hp.Q.value = 0.5;

    var shelf = offline.createBiquadFilter();
    shelf.type = "highshelf";
    shelf.frequency.value = 1681.97;
    shelf.gain.value = 4;

    src.connect(hp);
    hp.connect(shelf);
    shelf.connect(offline.destination);
    src.start();
    return offline.startRendering();
  }

  // 4 倍过采样后取样本峰值 → dBTP
  function measureTruePeak(ctx, buffer) {
    var channels = buffer.numberOfChannels;
    var length = buffer.length;
    var rate = buffer.sampleRate * 4;
    var offline = new OfflineAudioContext(channels, length * 4, rate);
    var src = offline.createBufferSource();
    src.buffer = buffer;
    src.connect(offline.destination);
    src.start();
    return offline.startRendering().then(function (rendered) {
      var peak = 0;
      for (var ch = 0; ch < channels; ch++) {
        var data = rendered.getChannelData(ch);
        for (var i = 0; i < data.length; i++) {
          var a = Math.abs(data[i]);
          if (a > peak) peak = a;
        }
      }
      return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    });
  }

  function toLUFS(meanSquare) {
    return -0.691 + 10 * Math.log10(meanSquare + 1e-12);
  }

  // 400ms 块、75% 重叠，按 BS.1770 的声道权重求和
  function blockLoudness(buffer) {
    var rate = buffer.sampleRate;
    var blockSize = Math.round(rate * 0.4);
    var hopSize = Math.round(rate * 0.1);
    var channels = buffer.numberOfChannels;
    var chData = [];
    for (var c = 0; c < channels; c++) chData.push(buffer.getChannelData(c));
    // BS.1770：单声道 1.0，双声道 L/R 各 1.0，多声道环绕各 1.41
    var weight = channels >= 5 ? 1.41 : 1.0;
    var blocks = [];
    for (var start = 0; start + blockSize <= buffer.length; start += hopSize) {
      var sum = 0;
      for (var ch = 0; ch < channels; ch++) {
        var d = chData[ch];
        for (var i = start; i < start + blockSize; i++) {
          var s = d[i];
          sum += weight * s * s;
        }
      }
      blocks.push(toLUFS(sum / blockSize));
    }
    return blocks;
  }

  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    var pos = (sorted.length - 1) * p;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  // EBU R128 gating：绝对门限 -70 LUFS，相对门限 = ungated - 10 LU
  function integratedLoudness(blocks) {
    if (!blocks.length) return -Infinity;
    var absGate = -70;
    var above = blocks.filter(function (l) { return l > absGate; });
    if (!above.length) above = blocks.slice();
    var sumEnergy = 0;
    above.forEach(function (l) { sumEnergy += Math.pow(10, (l + 0.691) / 10); });
    var ungated = toLUFS(sumEnergy / above.length);
    var relGate = ungated - 10;
    var gated = above.filter(function (l) { return l > relGate; });
    if (!gated.length) gated = above;
    var gatedEnergy = 0;
    gated.forEach(function (l) { gatedEnergy += Math.pow(10, (l + 0.691) / 10); });
    return toLUFS(gatedEnergy / gated.length);
  }

  // LRA：在相对 ungated -20 LU 门限内的块上取 10%~95% 百分位差
  function loudnessRange(blocks) {
    if (blocks.length < 2) return 0;
    var absGate = -70;
    var above = blocks.filter(function (l) { return l > absGate; });
    if (above.length < 2) return 0;
    var sumEnergy = 0;
    above.forEach(function (l) { sumEnergy += Math.pow(10, (l + 0.691) / 10); });
    var ungated = toLUFS(sumEnergy / above.length);
    var relGate = ungated - 20;
    var gated = above.filter(function (l) { return l > relGate; }).sort(function (a, b) { return a - b; });
    if (gated.length < 2) return 0;
    return percentile(gated, 0.95) - percentile(gated, 0.1);
  }

  // 每次新建 context，避免 context 被关闭后无法复用
  function newAudioCtx() { return new AudioContextCtor(); }

  function measureFile(file) {
    var ctx = newAudioCtx();
    var abPromise = file.arrayBuffer ? file.arrayBuffer() : arrayBufferViaReader(file);
    return abPromise.then(function (ab) { return ctx.decodeAudioData(ab); })
      .then(function (audioBuffer) {
        var duration = audioBuffer.duration;
        return applyKWeighting(ctx, audioBuffer).then(function (weighted) {
          var blocks = blockLoudness(weighted);
          var integrated = integratedLoudness(blocks);
          var lra = loudnessRange(blocks);
          return measureTruePeak(ctx, audioBuffer).then(function (peak) {
            try { ctx.close(); } catch (e) {}
            return {
              integrated: integrated,
              lra: lra,
              peak: peak,
              duration: duration,
              sampleRate: audioBuffer.sampleRate
            };
          });
        }, function (err) {
          try { ctx.close(); } catch (e) {}
          throw err;
        });
      }, function (err) {
        try { ctx.close(); } catch (e) {}
        throw err;
      });
  }

  function arrayBufferViaReader(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error("读取文件失败")); };
      reader.readAsArrayBuffer(file);
    });
  }

  /* ---------- UI ---------- */

  function fmtLUFS(v) { return isFinite(v) ? v.toFixed(1) : "—"; }
  function fmtPeak(v) { return isFinite(v) ? v.toFixed(1) : "—"; }
  function fmtTime(sec) {
    if (!isFinite(sec)) return "—";
    var m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  function render() {
    resultArea.hidden = queue.length === 0;
    if (!queue.length) return;
    var doneCount = queue.filter(function (q) { return q.status === "done" || q.status === "fail"; }).length;
    summary.textContent = "共 " + queue.length + " 个文件 · 已处理 " + doneCount;
    var html = queue.map(function (q) {
      var statusLabel = q.status === "pending" ? "测量中" : q.status === "done" ? "完成" : "失败";
      var statusClass = q.status === "pending" ? "pending" : q.status === "done" ? "done" : "fail";
      var body;
      if (q.status === "pending") {
        body = '<div class="result-body"><span class="spinner"></span>正在解码与计算…</div>';
      } else if (q.status === "fail") {
        body = '<div class="result-error">' + escapeHtml(q.error || "无法处理该文件") + '</div>';
      } else {
        var r = q.result;
        body =
          '<div class="result-body">' +
            '<div class="metrics">' +
              '<div class="metric primary"><span>INTEGRATED</span><b>' + fmtLUFS(r.integrated) + ' <small>LUFS</small></b></div>' +
              '<div class="metric"><span>RANGE</span><b>' + fmtLUFS(r.lra) + ' <small>LU</small></b></div>' +
              '<div class="metric"><span>TRUE PEAK</span><b>' + fmtPeak(r.peak) + ' <small>dBTP</small></b></div>' +
            '</div>' +
            '<div class="result-meta">时长 ' + fmtTime(r.duration) + ' · ' + Math.round(r.sampleRate / 1000) + ' kHz · 本机浏览器计算</div>' +
          '</div>';
      }
      return '<article class="result-item' + (q.status === "fail" ? ' is-error' : '') + '">' +
        '<div class="result-head"><span class="result-name">' + escapeHtml(q.file.name) + '</span>' +
        '<span class="result-status ' + statusClass + '">' + statusLabel + '</span></div>' + body + '</article>';
    }).join("");
    resultList.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function enqueue(files) {
    Array.prototype.forEach.call(files, function (file) {
      var item = { id: ++seq, file: file, status: "pending", result: null, error: null };
      queue.push(item);
      render();
      measureFile(file).then(function (result) {
        item.status = "done";
        item.result = result;
        render();
      }).catch(function (err) {
        item.status = "fail";
        item.error = (err && err.message) ? err.message : "浏览器无法解码该格式";
        render();
      });
    });
  }

  pickBtn.addEventListener("click", function (e) { e.stopPropagation(); fileInput.click(); });
  dropzone.addEventListener("click", function () { fileInput.click(); });
  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener("change", function () {
    if (fileInput.files && fileInput.files.length) enqueue(fileInput.files);
    fileInput.value = "";
  });

  ["dragenter", "dragover"].forEach(function (type) {
    dropzone.addEventListener(type, function (e) { e.preventDefault(); e.stopPropagation(); dropzone.classList.add("is-over"); });
  });
  ["dragleave", "drop"].forEach(function (type) {
    dropzone.addEventListener(type, function (e) { e.preventDefault(); e.stopPropagation(); dropzone.classList.remove("is-over"); });
  });
  dropzone.addEventListener("drop", function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) enqueue(e.dataTransfer.files);
  });
  // 防止拖到页面其它位置时浏览器直接打开文件
  window.addEventListener("dragover", function (e) { e.preventDefault(); });
  window.addEventListener("drop", function (e) { e.preventDefault(); });

  clearBtn.addEventListener("click", function () {
    queue = [];
    render();
  });

  // 滚动淡入
  var reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && reveals.length) {
    var obs = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) { entry.target.classList.add("is-visible"); obs.unobserve(entry.target); }
      });
    }, { threshold: 0.1 });
    reveals.forEach(function (el) { obs.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add("is-visible"); });
  }
})();
