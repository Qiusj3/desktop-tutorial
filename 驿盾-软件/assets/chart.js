/* ==========================================================================
   驿盾 · 图形层

   三个图都是为"仓情"设计的，不是图表库默认样式：

     line()    双轴折线 + 阈值分区 + 状态迁移标注 + 悬停读数
     ribbon()  状态时间带：把 24 小时压成一条色带，一行一个仓，
               一眼看出"谁在什么时候进的临界"——这是本页的主视觉
     phase()   相平面：横轴湿度、纵轴 tVOC/基线，标出霉变风险区，
               把"离散的报警"变成"一条正在往危险区跑的轨迹"

   坐标都用 CSS 像素，canvas 按 devicePixelRatio 放大，避免高分屏糊。
   ========================================================================== */

(function (global) {
  "use strict";

  var C = {
    ink: "#2C362F", ink2: "#5F6C62", ink3: "#97A097",
    rule: "#DDD3BF", ruleSoft: "#EBE4D4", paper: "#F6F1E6",
    vermilion: "#D6553E", moss: "#4E8F5F", amber: "#E0933C",
    slate: "#5B93B8", gold: "#C9A44C"
  };

  var STATE_COLOR = {
    normal: "#D5E3D5",
    critical: "#E9B463",
    alert: "#D6553E",
    calibrating: "#9EC4DB",
    fault: "#B49BC9"
  };
  var STATE_NAME = {
    normal: "正常", critical: "临界", alert: "腐败早期",
    calibrating: "标定中", fault: "传感器故障"
  };

  function pad2(n) { return String(n).padStart(2, "0"); }
  function hhmm(ts) { var d = new Date(ts); return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }
  function fmtDay(ts) {
    var d = new Date(ts);
    return (d.getMonth() + 1) + "/" + d.getDate();
  }
  function dateTime(ts) {
    var d = new Date(ts);
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + hhmm(ts);
  }

  function hiDPI(canvas, w, h) {
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }

  function niceRange(min, max, ticks) {
    if (!isFinite(min) || !isFinite(max)) return { min: 0, max: 1 };
    if (max - min < 1e-9) max = min + 1;
    var raw = (max - min) / ticks;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var norm = raw / mag;
    var step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    step *= mag;
    return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step };
  }

  function fmtNum(v) {
    if (Math.abs(v) < 1e-9) return "0";
    if (Math.abs(v) >= 1) return String(Math.round(v));
    return v.toFixed(1);
  }

  // ========================================================================
  //  1. 折线（双轴、阈值分区、迁移标注、悬停读数）
  // ========================================================================
  function line(canvas, opts) {
    var w = canvas.clientWidth || 600;
    var h = opts.height || 240;
    canvas.style.height = h + "px";
    var ctx = hiDPI(canvas, w, h);

    var pad = { l: 54, r: opts.showRight === false ? 18 : 46, t: 26, b: 26 };
    var iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
    var xs = opts.xs, n = xs.length;

    var yTicks = opts.yTicks || 4;
    var lMin = opts.left && opts.left.min, lMax = opts.left && opts.left.max;
    if (lMin === undefined || lMax === undefined) {
      var a = Infinity, b = -Infinity;
      for (var s of opts.series) {
        if (s.axis === "right") continue;
        for (var v of s.data) { if (v < a) a = v; if (v > b) b = v; }
      }
      var rr = niceRange(a, b, yTicks);
      lMin = rr.min; lMax = rr.max;
    }
    var rMin = opts.right && opts.right.min !== undefined ? opts.right.min : 0;
    var rMax = opts.right && opts.right.max !== undefined ? opts.right.max : 1;

    var X = function (i) { return pad.l + iw * i / (n - 1); };
    var YL = function (v) { return pad.t + ih * (1 - (v - lMin) / (lMax - lMin || 1)); };
    var YR = function (v) { return pad.t + ih * (1 - (v - rMin) / (rMax - rMin || 1)); };

    // 阈值分区（在网格之前，颜色极淡）
    if (opts.bands) {
      for (var band of opts.bands) {
        var Y = band.axis === "right" ? YR : YL;
        var y1 = Y(band.to), y2 = Y(band.from);
        ctx.fillStyle = band.color;
        ctx.fillRect(pad.l, Math.min(y1, y2), iw, Math.abs(y2 - y1));
      }
    }

    // 横向网格
    ctx.lineWidth = 1;
    ctx.font = "9.5px Consolas, monospace";
    for (var i = 0; i <= yTicks; i++) {
      var y = pad.t + ih * i / yTicks;
      ctx.strokeStyle = C.ruleSoft;
      ctx.beginPath();
      ctx.moveTo(pad.l, Math.round(y) + 0.5);
      ctx.lineTo(pad.l + iw, Math.round(y) + 0.5);
      ctx.stroke();

      ctx.fillStyle = C.ink3;
      ctx.textAlign = "right";
      ctx.fillText(fmtNum(lMax - (lMax - lMin) * i / yTicks), pad.l - 8, y + 3);
      if (opts.showRight !== false) {
        ctx.textAlign = "left";
        var rv = rMax - (rMax - rMin) * i / yTicks;
        ctx.fillText((rMax - rMin) > 5 ? String(Math.round(rv)) : rv.toFixed(1),
          pad.l + iw + 8, y + 3);
      }
    }

    // 左右轴上的小刻度（仪表感）
    ctx.strokeStyle = C.rule;
    for (var ti = 0; ti <= yTicks; ti++) {
      var ty = Math.round(pad.t + ih * ti / yTicks) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l - 4, ty); ctx.lineTo(pad.l, ty); ctx.stroke();
      if (opts.showRight !== false) {
        ctx.beginPath(); ctx.moveTo(pad.l + iw, ty); ctx.lineTo(pad.l + iw + 4, ty); ctx.stroke();
      }
    }

    // 阈值参考线
    if (opts.guides) {
      ctx.save();
      for (var g of opts.guides) {
        var gy = g.axis === "right" ? YR(g.v) : YL(g.v);
        if (gy < pad.t - 1 || gy > pad.t + ih + 1) continue;
        ctx.strokeStyle = g.color || C.amber;
        ctx.setLineDash(g.dash || [3, 4]);
        ctx.beginPath();
        ctx.moveTo(pad.l, Math.round(gy) + 0.5);
        ctx.lineTo(pad.l + iw, Math.round(gy) + 0.5);
        ctx.stroke();
        if (g.label) {
          ctx.setLineDash([]);
          ctx.font = '10px "Microsoft YaHei", sans-serif';
          ctx.fillStyle = g.color || C.amber;
          ctx.textAlign = "right";
          ctx.fillText(g.label, pad.l + iw - 5, gy - 4);
        }
      }
      ctx.restore();
    }

    // 状态迁移标注（只标最近两处，避免糊）
    if (opts.annotations && opts.annotations.length) {
      var ann = opts.annotations.slice(-2);
      for (var an of ann) {
        var ax = X(an.idx);
        ctx.save();
        ctx.strokeStyle = an.color || C.ink3;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(ax) + 0.5, pad.t);
        ctx.lineTo(Math.round(ax) + 0.5, pad.t + ih);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '10px "Microsoft YaHei", sans-serif';
        var tw = ctx.measureText(an.label).width + 8;
        var tx = Math.min(ax + 4, pad.l + iw - tw - 2);
        ctx.fillStyle = "rgba(255,253,248,.94)";
        ctx.fillRect(tx, pad.t - 16, tw, 15);
        ctx.fillStyle = an.color || C.ink2;
        ctx.textAlign = "left";
        ctx.fillText(an.label, tx + 4, pad.t - 5);
        ctx.restore();
      }
    }

    // 曲线
    for (var se of opts.series) {
      var SY = se.axis === "right" ? YR : YL;
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad.l, pad.t, iw, ih);
      ctx.clip();
      ctx.beginPath();
      ctx.strokeStyle = se.color;
      ctx.lineWidth = se.width || 1.6;
      ctx.setLineDash(se.dash || []);
      ctx.lineJoin = "round";
      for (var j = 0; j < n; j++) {
        var px = X(j), py = SY(se.data[j]);
        if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 底轴
    ctx.strokeStyle = C.ink;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(pad.l, Math.round(pad.t + ih) + 0.5);
    ctx.lineTo(pad.l + iw, Math.round(pad.t + ih) + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // X 轴刻度与时间
    ctx.font = "9.5px Consolas, monospace";
    ctx.fillStyle = C.ink3;
    ctx.textAlign = "center";
    var xTicks = opts.xTicks || 6;
    for (var k = 0; k <= xTicks; k++) {
      var idx = Math.round((n - 1) * k / xTicks);
      var xx = X(idx);
      ctx.strokeStyle = C.rule;
      ctx.beginPath();
      ctx.moveTo(Math.round(xx) + 0.5, pad.t + ih);
      ctx.lineTo(Math.round(xx) + 0.5, pad.t + ih + 4);
      ctx.stroke();
      ctx.fillText(opts.dateLabels ? fmtDay(xs[idx]) : hhmm(xs[idx]), xx, h - 8);
    }

    canvas._line = { opts: opts, pad: pad, iw: iw, ih: ih, n: n, X: X, YL: YL, YR: YR, lMin: lMin, lMax: lMax };

    if (!canvas._lineBound) {
      canvas._lineBound = true;
      canvas.addEventListener("mousemove", function (ev) {
        var c = canvas._line;
        if (!c) return;
        var rect = canvas.getBoundingClientRect();
        var t = (ev.clientX - rect.left - c.pad.l) / c.iw;
        canvas._hoverIdx = Math.max(0, Math.min(c.n - 1, Math.round(t * (c.n - 1))));
        line(canvas, c.opts);
      });
      canvas.addEventListener("mouseleave", function () {
        canvas._hoverIdx = null;
        if (canvas._line) line(canvas, canvas._line.opts);
      });
    }

    // 悬停：十字线 + 读数
    var hi = canvas._hoverIdx;
    if (hi != null && hi >= 0 && hi < n) {
      var hx = X(hi);
      ctx.save();
      ctx.strokeStyle = C.ink2;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(hx) + 0.5, pad.t);
      ctx.lineTo(Math.round(hx) + 0.5, pad.t + ih);
      ctx.stroke();
      ctx.setLineDash([]);

      var lines = [opts.dateLabels ? fmtDay(xs[hi]) + " " + hhmm(xs[hi]) : hhmm(xs[hi])];
      for (var sq of opts.series) {
        if (!sq.legend) continue;
        var vv = sq.data[hi];
        lines.push(sq.legend + "  " + (Math.abs(vv) >= 100 ? Math.round(vv) : vv.toFixed(2)));
      }
      ctx.font = '10.5px "Microsoft YaHei", sans-serif';
      var bw = 0;
      for (var l of lines) bw = Math.max(bw, ctx.measureText(l).width);
      bw += 18;
      var bh = lines.length * 17 + 12;
      var bx = hx + 12;
      if (bx + bw > w - 6) bx = hx - bw - 12;
      var by = pad.t + 8;
      ctx.fillStyle = "rgba(255,253,248,.96)";
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = C.ink2;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      ctx.fillStyle = C.ink;
      ctx.textAlign = "left";
      lines.forEach(function (ln, i2) { ctx.fillText(ln, bx + 9, by + 19 + i2 * 17); });
      ctx.restore();
    }
  }

  // ========================================================================
  //  2. 状态时间带
  // ========================================================================
  function ribbon(canvas, opts) {
    var nodes = opts.nodes || [];
    var rowH = 33, top = 26, bottom = 22, leftW = 138, rightW = 10;
    var rows = nodes.length;
    var cssH = top + rows * rowH + bottom;

    var w = canvas.clientWidth || 800;
    canvas.style.height = cssH + "px";
    var ctx = hiDPI(canvas, w, cssH);

    var x0 = leftW, x1 = w - rightW;
    var ts = nodes[0] ? nodes[0].series.ts : [];
    var n = ts.length;
    var t0 = ts[0], t1 = ts[n - 1];
    var span = t1 - t0 || 1;

    function xOfTime(t) { return x0 + (x1 - x0) * (t - t0) / span; }

    // 顶部小时刻度
    ctx.font = "9.5px Consolas, monospace";
    ctx.textBaseline = "alphabetic";
    var hourMs = 3600000;
    for (var t = Math.ceil(t0 / hourMs) * hourMs; t <= t1; t += hourMs) {
      var x = xOfTime(t);
      var d = new Date(t);
      if (d.getHours() % 6 === 0) {
        ctx.strokeStyle = C.rule;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, top - 7);
        ctx.lineTo(Math.round(x) + 0.5, top);
        ctx.stroke();
        ctx.fillStyle = C.ink3;
        ctx.textAlign = "center";
        ctx.fillText(pad2(d.getHours()) + ":00", x, top - 12);
      } else {
        ctx.strokeStyle = C.ruleSoft;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, top - 3);
        ctx.lineTo(Math.round(x) + 0.5, top);
        ctx.stroke();
      }
    }

    // 每行
    for (var r = 0; r < rows; r++) {
      var node = nodes[r];
      var y = top + r * rowH;

      // 左侧：编号 + 名称
      ctx.textAlign = "left";
      ctx.font = "9.5px Consolas, monospace";
      ctx.fillStyle = C.ink3;
      ctx.fillText(node.id, 0, y + 13);
      ctx.font = '11px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = node.online ? C.ink : C.ink3;
      var nm = node.name.length > 9 ? node.name.slice(0, 8) + "…" : node.name;
      ctx.fillText(nm, 0, y + 28);

      // 轨道底
      var barY = y + 10, barH = 13;
      ctx.fillStyle = "#EFE8D8";
      ctx.fillRect(x0, barY, x1 - x0, barH);

      if (!node.online) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, barY, x1 - x0, barH);
        ctx.clip();
        ctx.strokeStyle = C.rule;
        ctx.lineWidth = 1;
        for (var hx = x0 - barH; hx < x1 + barH; hx += 7) {
          ctx.beginPath();
          ctx.moveTo(hx, barY + barH);
          ctx.lineTo(hx + barH, barY);
          ctx.stroke();
        }
        ctx.restore();
      } else {
        var st = node.series.state;
        var start = 0;
        for (var i = 1; i <= n; i++) {
          if (i === n || st[i] !== st[start]) {
            var xa = xOfTime(ts[start]);
            var xb = xOfTime(ts[Math.min(i, n - 1)]);
            ctx.fillStyle = STATE_COLOR[st[start]] || STATE_COLOR.normal;
            ctx.fillRect(xa, barY, Math.max(1.2, xb - xa + 0.8), barH);
            start = i;
          }
        }
      }

      // 行分隔线
      ctx.strokeStyle = C.ruleSoft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y + rowH) + 0.5);
      ctx.lineTo(w, Math.round(y + rowH) + 0.5);
      ctx.stroke();
    }

    // "现在"标线（标签放到底部，避免和整点刻度打架）
    ctx.save();
    ctx.strokeStyle = C.ink;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x1) + 0.5, top - 4);
    ctx.lineTo(Math.round(x1) + 0.5, top + rows * rowH);
    ctx.stroke();
    ctx.restore();
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = C.ink2;
    ctx.textAlign = "right";
    ctx.fillText("现在", x1, top + rows * rowH + 15);

    canvas._ribbon = { opts: opts, x0: x0, x1: x1, top: top, rowH: rowH, rows: rows, span: span, t0: t0, ts: ts, n: n };

    if (!canvas._ribbonBound) {
      canvas._ribbonBound = true;
      canvas.addEventListener("mousemove", function (ev) {
        var g = canvas._ribbon;
        if (!g) return;
        var rect = canvas.getBoundingClientRect();
        var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
        if (mx < g.x0 || mx > g.x1) { canvas._ribbonHover = null; ribbon(canvas, g.opts); return; }
        var row = Math.floor((my - g.top) / g.rowH);
        if (row < 0 || row >= g.rows) { canvas._ribbonHover = null; ribbon(canvas, g.opts); return; }
        var frac = (mx - g.x0) / (g.x1 - g.x0);
        var idx = Math.max(0, Math.min(g.n - 1, Math.round(frac * (g.n - 1))));
        canvas._ribbonHover = { row: row, idx: idx, mx: mx, my: my };
        ribbon(canvas, g.opts);
      });
      canvas.addEventListener("mouseleave", function () {
        canvas._ribbonHover = null;
        if (canvas._ribbon) ribbon(canvas, canvas._ribbon.opts);
      });
      canvas.addEventListener("click", function (ev) {
        var g = canvas._ribbon;
        if (!g) return;
        var rect = canvas.getBoundingClientRect();
        var my = ev.clientY - rect.top;
        var row = Math.floor((my - g.top) / g.rowH);
        if (row >= 0 && row < g.rows && g.opts.onPick) {
          g.opts.onPick(g.opts.nodes[row].id);
        }
      });
    }

    // 悬停读数
    var hov = canvas._ribbonHover;
    if (hov) {
      var nodeH = nodes[hov.row];
      var stateH = nodeH.online ? (nodeH.series.state[hov.idx] || "normal") : "offline";
      var timeH = new Date(ts[hov.idx]);
      var linesH = [
        nodeH.id + "  " + nodeH.name,
        pad2(timeH.getMonth() + 1) + "-" + pad2(timeH.getDate()) + " " +
          pad2(timeH.getHours()) + ":" + pad2(timeH.getMinutes()),
        (nodeH.online ? (STATE_NAME[stateH] || "") : "离线") +
          (nodeH.online ? " 风险分 " + nodeH.series.score[hov.idx].toFixed(3) : "")
      ];

      ctx.font = '11px "Microsoft YaHei", sans-serif';
      var bw2 = 0;
      for (var lh of linesH) bw2 = Math.max(bw2, ctx.measureText(lh).width);
      bw2 += 20;
      var bh2 = linesH.length * 17 + 12;
      var bx2 = hov.mx + 14;
      if (bx2 + bw2 > w - 6) bx2 = hov.mx - bw2 - 14;
      var by2 = Math.max(2, hov.my - bh2 - 10);

      ctx.fillStyle = "rgba(255,253,248,.97)";
      ctx.fillRect(bx2, by2, bw2, bh2);
      ctx.strokeStyle = C.ink2;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx2 + 0.5, by2 + 0.5, bw2 - 1, bh2 - 1);
      ctx.fillStyle = C.ink;
      ctx.textAlign = "left";
      linesH.forEach(function (ln, i3) {
        ctx.font = i3 === 2
          ? '11px "Microsoft YaHei", sans-serif'
          : "10.5px Consolas, monospace";
        ctx.fillText(ln, bx2 + 10, by2 + 18 + i3 * 17);
      });
    }
  }

  // ========================================================================
  //  3. 相平面：湿度 × 气体倍数
  // ========================================================================
  function phase(canvas, node, opts) {
    opts = opts || {};
    var w = canvas.clientWidth || 420;
    var h = opts.height || 268;
    canvas.style.height = h + "px";
    var ctx = hiDPI(canvas, w, h);

    var pad = { l: 56, r: 20, t: 18, b: 36 };
    var iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;

    var rhMin = 30, rhMax = 100;
    var rMin = 0, rMax = 5;  // log2(1) .. log2(32)

    var X = function (rh) { return pad.l + iw * (rh - rhMin) / (rhMax - rhMin); };
    var Y = function (ratio) {
      var lg = Math.max(0, Math.min(rMax, Math.log2(Math.max(ratio, 1))));
      return pad.t + ih * (1 - lg / rMax);
    };

    // 危险区：RH ≥ 75 且 tVOC ≥ 2× 基线
    ctx.save();
    ctx.fillStyle = "rgba(214,85,62,.07)";
    ctx.fillRect(X(75), Y(32), X(100) - X(75), Y(2) - Y(32));
    ctx.strokeStyle = "rgba(214,85,62,.40)";
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(X(75) + 0.5, Y(32) + 0.5, X(100) - X(75) - 1, Y(2) - Y(32) - 1);
    ctx.restore();

    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = "rgba(214,85,62,.95)";
    ctx.textAlign = "left";
    ctx.fillText("霉变风险区", X(75) + 8, Y(32) + 15);

    // 网格
    ctx.font = "9.5px Consolas, monospace";
    ctx.lineWidth = 1;
    for (var rh = 40; rh <= 100; rh += 10) {
      var gx = X(rh);
      ctx.strokeStyle = C.ruleSoft;
      ctx.beginPath();
      ctx.moveTo(Math.round(gx) + 0.5, pad.t);
      ctx.lineTo(Math.round(gx) + 0.5, pad.t + ih);
      ctx.stroke();
      ctx.fillStyle = C.ink3;
      ctx.textAlign = "center";
      ctx.fillText(String(rh), gx, h - 16);
    }
    for (var lg = 0; lg <= rMax; lg++) {
      var gy = Y(Math.pow(2, lg));
      ctx.strokeStyle = C.ruleSoft;
      ctx.beginPath();
      ctx.moveTo(pad.l, Math.round(gy) + 0.5);
      ctx.lineTo(pad.l + iw, Math.round(gy) + 0.5);
      ctx.stroke();
      ctx.fillStyle = C.ink3;
      ctx.textAlign = "right";
      ctx.fillText(String(Math.pow(2, lg)) + "×", pad.l - 8, gy + 3);
    }

    // 轴标题
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = C.ink3;
    ctx.textAlign = "center";
    ctx.fillText("相对湿度  %RH", pad.l + iw / 2, h - 3);
    ctx.save();
    ctx.translate(13, pad.t + ih / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("tVOC / 基线", 0, 0);
    ctx.restore();

    // 轨迹：全程淡色，最近两小时朱砂
    var s = node.series;
    var n = s.ts.length;
    var base = node.baseline || 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, iw, ih);
    ctx.clip();

    ctx.beginPath();
    for (var i = 0; i < n; i += 2) {
      var px = X(s.rh[i]), py = Y(s.tvoc[i] / base);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "rgba(95,108,98,.30)";
    ctx.lineWidth = 1;
    ctx.stroke();

    var recent = Math.max(0, n - 120);
    ctx.beginPath();
    for (var j = recent; j < n; j += 1) {
      var rx = X(s.rh[j]), ry = Y(s.tvoc[j] / base);
      if (j === recent) ctx.moveTo(rx, ry); else ctx.lineTo(rx, ry);
    }
    ctx.strokeStyle = C.vermilion;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // 当前点
    var lx = X(s.rh[n - 1]), ly = Y(s.tvoc[n - 1] / base);
    ctx.beginPath();
    ctx.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx.fillStyle = C.vermilion;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(lx, ly, 7, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(214,85,62,.35)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = C.vermilion;
    ctx.textAlign = "left";
    ctx.fillText("现在", lx + 10, ly - 5);

    // 底轴
    ctx.strokeStyle = C.ink;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(pad.l, Math.round(pad.t + ih) + 0.5);
    ctx.lineTo(pad.l + iw, Math.round(pad.t + ih) + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  global.YidunChart = { line: line, ribbon: ribbon, phase: phase };
})(window);
