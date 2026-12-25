/* ==========================================================================
   驿盾 · 上位机逻辑

   没有框架、没有构建步骤。结构就三件事：
     state  —— 当前页面、节点、筛选
     render —— 按页面性质拼 HTML
     paint  —— 把 canvas 交给 YidunChart 画

   刻意保留这个规模：赛前一晚要改文案、改一行阈值，不该去翻构建配置。
   ========================================================================== */

(function () {
  "use strict";

  var D = window.YIDUN_DEMO;
  var CFG_KEY = "yidun.params.v2";
  var LABEL_KEY = "yidun.labels.v1";
  var FIELD_KEY = "yidun.field.v1";

  var state = {
    page: "overview",
    nodeId: null,
    nodes: D.nodes,
    alarms: D.alarms,
    params: loadParams(),
    template: loadTemplateKey(),
    labels: loadLabels(),
    field: loadField(),
    compareA: loadChoice("yidun.compare.a", "YD-02"),
    compareB: loadChoice("yidun.compare.b", "YD-08"),
    fieldNodeId: null,
    nodeFilter: "all",
    alarmFilter: "all",
    live: null,
    liveAt: 0,
    liveTimer: null,
    replayTimer: null,
    devIp: ""
  };

  var WD = ["日", "一", "二", "三", "四", "五", "六"];

  // ---------------------------------------------------------------- 工具
  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function pad2(n) { return String(n).padStart(2, "0"); }

  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function relTime(ts) {
    var s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return s + " 秒前";
    if (s < 3600) return Math.round(s / 60) + " 分钟前";
    return Math.round(s / 3600) + " 小时前";
  }
  function cnDate(ts) {
    var d = new Date(ts);
    return d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 星期" + WD[d.getDay()];
  }

  var LEVEL = {
    normal: "正常",
    critical: "临界",
    alert: "腐败早期",
    calibrating: "标定中",
    fault: "传感器故障",
    offline: "离线"
  };

  var OUTCOME = {
    open: { text: "未闭环", color: "var(--vermilion)" },
    escalated: { text: "已升级", color: "var(--amber)" },
    recovered: { text: "已恢复", color: "var(--moss)" },
    changed: { text: "已转状态", color: "var(--ink-3)" }
  };

  function mark(lv) {
    return '<span class="mark ' + lv + '"><i></i>' + (LEVEL[lv] || lv) + "</span>";
  }

  function nodeLevel(n) {
    if (!n.online) return "offline";
    return n.latest.state;
  }

  // ---------------------------------------------------------------- 参数
  function loadParams() {
    try {
      var raw = localStorage.getItem(CFG_KEY);
      if (raw) return Object.assign({}, D.firmwareDefaults, JSON.parse(raw));
    } catch (e) { /* 无痕模式 */ }
    return Object.assign({}, D.firmwareDefaults);
  }
  function saveParams(p) {
    state.params = p;
    try { localStorage.setItem(CFG_KEY, JSON.stringify(p)); } catch (e) { /* ignore */ }
  }

  function loadTemplateKey() {
    try { return localStorage.getItem("yidun.template.v1") || ""; } catch (e) { return ""; }
  }

  function loadChoice(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch (e) { return fallback; }
  }
  function saveChoice(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- 现场打标 / 确认
  // 标注按告警编号存：演示数据的编号是稳定的；实机上应换成设备生成的事件号。
  function loadLabels() {
    try {
      var raw = localStorage.getItem(LABEL_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    // 演示预置，让对照分析页第一次打开就有已确认/待查的样本；按钮可覆盖
    return Object.assign({}, D.demoLabels || {});
  }
  function saveLabels() {
    try { localStorage.setItem(LABEL_KEY, JSON.stringify(state.labels)); } catch (e) { /* ignore */ }
  }
  function loadField() {
    try {
      var raw = localStorage.getItem(FIELD_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return {};
  }
  function saveField() {
    try { localStorage.setItem(FIELD_KEY, JSON.stringify(state.field)); } catch (e) { /* ignore */ }
  }

  var LABEL_DEFS = [
    { v: "true", t: "确认", title: "现场确认确有异常" },
    { v: "false", t: "误报", title: "现场核实为误报" },
    { v: "unsure", t: "待查", title: "还不能确定" }
  ];
  var LABEL_TEXT = { "true": "确认异常", "false": "误报", "unsure": "待查" };
  var FIELD_RESULT = {
    confirm: "确认异常", "false": "误报", handled: "已处置", patrol: "仅巡查"
  };

  function labelOf(a) { return state.labels[a.id] || null; }

  function labelBtns(a) {
    var cur = labelOf(a);
    return '<span class="tag-btns">' + LABEL_DEFS.map(function (d) {
      return '<button class="tag-btn ' + d.v + (cur && cur.v === d.v ? " active" : "") +
        '" data-label="' + d.v + '" data-lkey="' + esc(a.id) + '" title="' + d.title + '">' +
        d.t + "</button>";
    }).join("") + "</span>";
  }

  function labelStats() {
    var out = { total: state.alarms.length, labeled: 0, confirmed: 0, wrong: 0, unsure: 0 };
    state.alarms.forEach(function (a) {
      var l = state.labels[a.id];
      if (!l) return;
      out.labeled++;
      if (l.v === "true") out.confirmed++;
      else if (l.v === "false") out.wrong++;
      else out.unsure++;
    });
    out.pending = out.total - out.labeled;
    out.precisionLabeled = out.confirmed + out.wrong;
    out.falseRate = out.precisionLabeled
      ? Math.round((out.wrong / out.precisionLabeled) * 100)
      : null;
    return out;
  }

  function setLabel(id, v) {
    state.labels[id] = { v: v, by: "本机", at: Date.now() };
    saveLabels();
  }

  function fieldOf(n) { return state.field[n.id] || null; }

  // ---------------------------------------------------------------- 通风 / 室外气象
  function esat(t) {
    return 6.112 * Math.exp((17.62 * t) / (243.12 + t));
  }
  // 绝对湿度 g/m³：判断"室外的空气是不是真的比库内干"，不能只看 RH
  function absHum(t, rh) {
    var e = (Math.max(0, Math.min(100, rh)) / 100) * esat(t);
    return (216.7 * e) / (t + 273.15);
  }
  function hm(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function ventFor(n) {
    var o = D.outdoor;
    var oi = o.ts.length - 1;
    var tOut = o.temp[oi], rhOut = o.rh[oi];
    var tIn = n.latest.temp, rhIn = n.latest.rh;
    var ahIn = absHum(tIn, rhIn), ahOut = absHum(tOut, rhOut);
    var d = ahIn - ahOut;
    var dpIn = dewPoint(tIn, rhIn), dpOut = dewPoint(tOut, rhOut);

    if (!n.online) {
      return { level: "off", title: "离线", tOut: tOut, rhOut: rhOut, dpOut: dpOut,
        dpIn: dpIn, ahIn: ahIn, ahOut: ahOut, delta: d,
        reason: "设备离线，室内数据已过期，当前不做通风判定。" };
    }

    var level = "ok", title = "适宜";
    var reason;
    if (d >= 1.0) {
      reason = "室外含湿量比库内低 " + d.toFixed(1) + " g/m³，通风能把水汽带走。";
    } else if (d >= 0.2) {
      level = "warn"; title = "谨慎";
      reason = "室外只比库内干 " + d.toFixed(1) + " g/m³，除湿能力有限，建议短时通风并配合除湿。";
    } else {
      level = "bad"; title = "不宜";
      reason = "室外含湿量不低于库内（差值 " + d.toFixed(1) +
        " g/m³），开窗/风机可能把水汽带进来。";
    }

    if (level === "ok" && tOut >= tIn + 5) {
      level = "warn"; title = "谨慎";
      reason = "空气够干，但室外比库内高 " + (tOut - tIn).toFixed(1) +
        "℃，会明显抬高库温，建议只在夜间或短时通风。";
    } else if (level === "ok" && tOut <= tIn - 2) {
      reason += " 室外温度也更低，兼有降温效果。";
    }

    return { level: level, title: title, tOut: tOut, rhOut: rhOut, dpOut: dpOut,
      dpIn: dpIn, ahIn: ahIn, ahOut: ahOut, delta: d, reason: reason };
  }

  function ventStats(n) {
    var o = D.outdoor, s = n.series;
    var counts = { ok: 0, warn: 0, bad: 0 };
    var start = -1, best = null, bestLen = 0;
    for (var i = 0; i < s.ts.length; i++) {
      var d = absHum(s.temp[i], s.rh[i]) - absHum(o.temp[i], o.rh[i]);
      var lv = "bad";
      if (d >= 1.0) lv = "ok";
      else if (d >= 0.2) lv = "warn";
      counts[lv]++;
      if (lv === "ok") {
        if (start < 0) start = i;
        var len = i - start + 1;
        if (len > bestLen) { bestLen = len; best = { from: start, to: i }; }
      } else {
        start = -1;
      }
    }
    return { counts: counts, best: best, bestLen: bestLen };
  }

  function ventBandSvg(n) {
    var o = D.outdoor, s = n.series, N = s.ts.length;
    var W = 680, H = 62, x0 = 10, bw = W - 20;
    var bins = 144, binMin = Math.round(N / bins);
    var out = '<svg class="vent-band" viewBox="0 0 ' + W + " " + H +
      '" role="img" aria-label="过去24小时通风适宜性">';
    out += '<text x="' + x0 + '" y="12" fill="#97A097" font-size="9">过去 24 小时通风条件</text>';
    for (var b = 0; b < bins; b++) {
      var i = Math.min(N - 1, b * binMin);
      var d = absHum(s.temp[i], s.rh[i]) - absHum(o.temp[i], o.rh[i]);
      var color = d >= 1.0 ? "#9CC49B" : d >= 0.2 ? "#E9B463" : "#DC8B7D";
      var x = x0 + (b / bins) * bw;
      out += '<rect x="' + x.toFixed(1) + '" y="22" width="' + (bw / bins + 0.4).toFixed(1) +
        '" height="16" fill="' + color + '"/>';
    }
    for (var k = 0; k <= 4; k++) {
      var idx = Math.round((k / 4) * (N - 1));
      var xk = x0 + (k / 4) * bw;
      out += '<line x1="' + xk + '" y1="38" x2="' + xk + '" y2="42" stroke="#97A097" stroke-width="1"/>';
      out += '<text x="' + xk + '" y="55" text-anchor="' + (k === 0 ? "start" : k === 4 ? "end" : "middle") +
        '" fill="#97A097" font-size="9">' + (k === 4 ? "现在" : hm(s.ts[idx])) + "</text>";
    }
    return out + "</svg>";
  }

  // ---------------------------------------------------------------- 提示
  var toastTimer = null;
  function toast(msg) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  // ---------------------------------------------------------------- 通用块
  function sec(idx, title, meta) {
    return '<div class="sec"><span class="idx">' + idx + '</span><h2>' + title +
      '</h2><span class="rule"></span>' +
      (meta ? '<span class="meta">' + meta + "</span>" : "") + "</div>";
  }

  function fig(value, label, cls, unit) {
    return '<div class="fig ' + (cls || "") + '"><div class="n">' + value +
      (unit ? "<small>" + unit + "</small>" : "") + '</div><div class="k">' + label + "</div></div>";
  }

  function foot() {
    return '<div class="foot">' +
      "<span>驿盾 v" + D.version + "</span>" +
      "<span>固件 v1.1</span>" +
      "<span>YIDUN-P2 / 65 B</span>" +
      '<span class="grow"></span>' +
      "<span>离线运行 · 数据不出本地</span>" +
      "</div>";
  }

  // ---------------------------------------------------------------- 品类图标
  var STATE_HEX = {
    normal: "#4E8F5F", critical: "#E0933C", alert: "#D6553E",
    calibrating: "#5B93B8", fault: "#7C5FA8", offline: "#97A097"
  };

  function produce(goods) {
    if (goods.indexOf("稻") >= 0) return { color: "#C9A44C", tint: "#F6EDD2", key: "grain" };
    if (goods.indexOf("柑橘") >= 0) return { color: "#E0933C", tint: "#FAECD7", key: "citrus" };
    if (goods.indexOf("玉米") >= 0) return { color: "#DDB94E", tint: "#F7EFD4", key: "corn" };
    if (goods.indexOf("小麦") >= 0) return { color: "#C7A253", tint: "#F4EAD2", key: "wheat" };
    if (goods.indexOf("甘薯") >= 0) return { color: "#B0675A", tint: "#F5E6E1", key: "sweet" };
    if (goods.indexOf("苹果") >= 0) return { color: "#D2544A", tint: "#F8E5E1", key: "apple" };
    return { color: "#4E8F5F", tint: "#E6F0E5", key: "leaf" };
  }

  function glyphInner(key, color) {
    var green = "#4E8F5F";
    if (key === "grain" || key === "wheat") {
      return '<path d="M16 29 V9" stroke="' + color + '" stroke-width="2" stroke-linecap="round"/>' +
        '<ellipse cx="16" cy="9" rx="3" ry="5" fill="' + color + '"/>' +
        '<ellipse cx="11.4" cy="15" rx="2.4" ry="4" fill="' + color + '" transform="rotate(-30 11.4 15)"/>' +
        '<ellipse cx="20.6" cy="15" rx="2.4" ry="4" fill="' + color + '" transform="rotate(30 20.6 15)"/>' +
        '<ellipse cx="11.4" cy="22" rx="2.4" ry="4" fill="' + color + '" transform="rotate(-30 11.4 22)"/>' +
        '<ellipse cx="20.6" cy="22" rx="2.4" ry="4" fill="' + color + '" transform="rotate(30 20.6 22)"/>';
    }
    if (key === "citrus") {
      return '<circle cx="16" cy="18" r="9" fill="' + color + '"/>' +
        '<path d="M16 9 C19 5 24 4 28 5 C26 9 22 11 17 11 Z" fill="' + green + '"/>' +
        '<path d="M16 9 V5" stroke="' + green + '" stroke-width="1.6" stroke-linecap="round"/>';
    }
    if (key === "corn") {
      return '<ellipse cx="16" cy="14" rx="6" ry="11" fill="' + color + '"/>' +
        '<path d="M10 21 C6 24 5 27 6 30 C9 28 12 25 13 22 Z" fill="' + green + '"/>' +
        '<path d="M22 21 C26 24 27 27 26 30 C23 28 20 25 19 22 Z" fill="' + green + '"/>' +
        '<path d="M13 6 V23 M16 5 V24 M19 6 V23" stroke="#C9A63F" stroke-width="0.8" opacity=".75"/>';
    }
    if (key === "sweet") {
      return '<path d="M7 20 C7 13 12 9 18 9 C24 10 27 14 26 19 C25 25 18 28 12 26 C9 25 7 23 7 20 Z" fill="' + color + '"/>' +
        '<path d="M9 15 C13 12 18 12 22 14" stroke="#9A5A4E" stroke-width="1.1" opacity=".55" stroke-linecap="round"/>';
    }
    if (key === "apple") {
      return '<circle cx="16" cy="18" r="9" fill="' + color + '"/>' +
        '<path d="M16 10 C16 7 17.5 5 20 4" stroke="#6B5540" stroke-width="1.6" stroke-linecap="round"/>' +
        '<path d="M17 8 C20 5 24 5 26 6 C24 9 20 10 17 10 Z" fill="' + green + '"/>';
    }
    return '<path d="M16 27 C8 22 6 14 10 7 C18 9 24 15 22 23 C21 25 18 26 16 27 Z" fill="' + color + '"/>';
  }

  function glyph(key, color, size) {
    return '<svg viewBox="0 0 32 32" width="' + size + '" height="' + size +
      '" aria-hidden="true">' + glyphInner(key, color) + "</svg>";
  }

  function glyphBox(n, px) {
    var p = produce(n.goods);
    var s = px || 38;
    return '<span class="glyph" style="width:' + s + "px;height:" + s + "px;flex:0 0 " + s +
      "px;background:" + p.tint + '">' + glyph(p.key, p.color, Math.round(s * 0.58)) + "</span>";
  }

  // 24 小时风险走势缩略线（内联 SVG，不依赖 canvas）
  function sparkline(n) {
    var sc = STATE_HEX[nodeLevel(n)] || STATE_HEX.normal;
    var vals = n.series.score;
    var W = 200, H = 34, nPts = 96;
    var d = "";
    for (var i = 0; i < nPts; i++) {
      var idx = Math.round((i * (vals.length - 1)) / (nPts - 1));
      var x = (i / (nPts - 1)) * W;
      var y = H - Math.min(Math.max(vals[idx], 0), 1) * (H - 4) - 2;
      d += (i ? " L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    }
    return '<div class="spark"><svg viewBox="0 0 ' + W + " " + H +
      '" preserveAspectRatio="none">' +
      '<path d="' + d + " L" + W + " " + H + " L0 " + H + '" fill="' + sc + '" opacity=".10"/>' +
      '<path d="' + d + '" fill="none" stroke="' + sc + '" stroke-width="1.5" ' +
      'stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg></div>';
  }

  function nodeCard(n) {
    var lv = nodeLevel(n);
    var sc = STATE_HEX[lv] || STATE_HEX.normal;
    var v = ventFor(n);
    var f = fieldOf(n);
    return '<div class="node-card" data-node="' + n.id + '">' +
      '<div class="top">' + glyphBox(n, 38) +
        '<div class="grow"><div class="nm">' + esc(n.name) + "</div>" +
          '<div class="sub">' + esc(n.village) + " · " + esc(n.goods) + " · " + esc(n.form) + "</div></div>" +
        mark(lv) +
      "</div>" +
      '<div class="mid"><div class="risk" style="color:' + sc + '">' +
        (n.online ? n.latest.score.toFixed(3) : "—") + "<small>风险分</small></div>" +
        '<div class="vals">' +
          "<span>温度<b>" + (n.online ? n.latest.temp.toFixed(1) + "℃" : "—") + "</b></span>" +
          "<span>湿度<b>" + (n.online ? n.latest.rh.toFixed(0) + "%" : "—") + "</b></span>" +
          "<span>tVOC<b>" + (n.online ? Math.round(n.latest.tvoc) : "—") + "</b></span>" +
        "</div></div>" +
      sparkline(n) +
      '<div class="card-foot">' +
        '<span class="vent-tag ' + v.level + '">通风' + v.title + "</span>" +
        (f ? '<span class="field-tag">现场已确认</span>' : "") +
        '<span class="grow"></span>' +
        '<span>室外 ' + Math.round(v.tOut) + "℃ / " + Math.round(v.rhOut) + "%</span>" +
      "</div>" +
      "</div>";
  }

  // ---------------------------------------------------------------- 片区示意
  function fieldRect(x, y, w, h, rot, fill) {
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
      '" rx="22" fill="' + fill + '" transform="rotate(' + rot + " " + (x + w / 2) + " " + (y + h / 2) + ')"/>';
  }

  function house(x, y, c1, c2) {
    return '<g transform="translate(' + x + "," + y + ')">' +
      '<rect x="-9" y="-4" width="18" height="12" rx="2" fill="' + (c1 || "#E4D4BA") + '"/>' +
      '<path d="M-13 -4 L0 -14 L13 -4 Z" fill="' + (c2 || "#C99074") + '"/></g>';
  }

  var MAP_POS = {
    "YD-01": [160, 140], "YD-02": [380, 108], "YD-03": [322, 272],
    "YD-04": [665, 142], "YD-05": [652, 366], "YD-06": [120, 350],
    "YD-07": [170, 258], "YD-08": [590, 188]
  };

  function mapSvg(nodes) {
    var s = '<svg class="cmd-map" viewBox="0 0 800 470" role="img" aria-label="片区仓储风险分布">';
    s += '<defs>' +
      '<linearGradient id="mapBg" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#FBF6EA"/><stop offset="1" stop-color="#F1E9D8"/>' +
      "</linearGradient>" +
      '<radialGradient id="mapGlow" cx=".5" cy=".42" r=".65">' +
        '<stop offset="0" stop-color="#DCE8D4" stop-opacity=".35"/>' +
        '<stop offset="1" stop-color="#F1E9D8" stop-opacity="0"/>' +
      "</radialGradient>" +
      '<linearGradient id="riverGrad" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#C6DFE6"/><stop offset="1" stop-color="#E4F1F4"/>' +
      "</linearGradient>" +
      '<clipPath id="mapClip"><rect x="0" y="0" width="800" height="470" rx="4"/></clipPath>' +
      "</defs>";

    s += '<rect x="0" y="0" width="800" height="470" rx="4" fill="url(#mapBg)"/>';
    s += '<rect x="0" y="0" width="800" height="470" rx="4" fill="url(#mapGlow)"/>';

    s += '<g clip-path="url(#mapClip)">';
    // 地形层：三组缓慢的等高线和浅色山脊，全部是示意，不用于实际定位。
    s += '<g fill="none" stroke="#C5BFAF" stroke-width="1" opacity=".22">' +
      '<ellipse cx="205" cy="170" rx="178" ry="92" transform="rotate(-12 205 170)"/>' +
      '<ellipse cx="205" cy="170" rx="132" ry="67" transform="rotate(-12 205 170)"/>' +
      '<ellipse cx="205" cy="170" rx="82" ry="40" transform="rotate(-12 205 170)"/>' +
      '<ellipse cx="625" cy="295" rx="158" ry="98" transform="rotate(18 625 295)"/>' +
      '<ellipse cx="625" cy="295" rx="112" ry="67" transform="rotate(18 625 295)"/>' +
      '<ellipse cx="625" cy="295" rx="64" ry="37" transform="rotate(18 625 295)"/>' +
      '<ellipse cx="410" cy="390" rx="210" ry="52" transform="rotate(-4 410 390)"/>' +
      "</g>";
    s += '<path d="M0 246 C92 208 166 246 246 220 S392 168 470 210 S640 286 800 238 L800 470 L0 470 Z" fill="#E8F0E2" opacity=".55"/>';
    s += '<path d="M0 330 C128 292 214 336 326 304 S512 264 612 300 S722 348 800 322 L800 470 L0 470 Z" fill="#EFE9D2" opacity=".78"/>';
    s += '<path d="M0 74 C128 34 208 78 310 54 S494 10 610 58 S730 94 800 66 L800 0 L0 0 Z" fill="#F4ECD8" opacity=".62"/>';

    // 农田/地块
    s += '<g opacity=".30" stroke="#C7D2BD" stroke-width="1">' +
      '<path d="M54 152 L184 128 L214 198 L86 224 Z" fill="#DCE8D2"/>' +
      '<path d="M272 222 L398 188 L430 252 L302 288 Z" fill="#EADFC4"/>' +
      '<path d="M496 224 L604 210 L632 284 L518 302 Z" fill="#E7EFE0"/>' +
      '<path d="M92 292 L216 278 L242 356 L118 368 Z" fill="#EEE7D1"/>' +
      '<path d="M452 76 L574 60 L600 124 L474 140 Z" fill="#E9F0E3"/>' +
      "</g>";

    s += '<g fill="#D5E4CD">' +
      '<circle cx="70" cy="170" r="8"/><circle cx="88" cy="164" r="6"/><circle cx="96" cy="174" r="5"/>' +
      '<circle cx="420" cy="332" r="8"/><circle cx="438" cy="326" r="6"/><circle cx="446" cy="336" r="5"/>' +
      '<circle cx="642" cy="120" r="7"/><circle cx="656" cy="128" r="5"/>' +
      '<circle cx="250" cy="384" r="7"/><circle cx="266" cy="390" r="5"/>' +
      "</g>";
    s += house(96, 250) + house(230, 90) + house(420, 200) + house(600, 300) + house(360, 390);

    // 河道
    s += '<path d="M748 -20 C690 72 770 162 714 250 C654 346 738 408 706 490" fill="none" stroke="#D4E7EC" stroke-width="32"/>';
    s += '<path d="M748 -20 C690 72 770 162 714 250 C654 346 738 408 706 490" fill="none" stroke="url(#riverGrad)" stroke-width="4" opacity=".82"/>';
    s += '<path d="M748 -20 C690 72 770 162 714 250 C654 346 738 408 706 490" fill="none" stroke="#B6D6E1" stroke-width="1" opacity=".55"/>';
    s += '<path d="M724 128 C684 150 668 182 652 214" fill="none" stroke="#C9DFE5" stroke-width="2" opacity=".65"/>';

    // 道路
    s += '<g fill="none" stroke="#D8C9B0" stroke-linecap="round" opacity=".28">' +
      '<path d="M-10 332 C136 302 236 334 360 292 S550 256 810 188" stroke-width="1.4"/>' +
      '<path d="M330 308 C356 232 408 174 486 102" stroke-width="1.1"/>' +
      '<path d="M118 350 C228 360 280 326 330 308 S476 286 652 366" stroke-width="1"/>' +
      '<path d="M380 108 C450 152 500 178 590 188 S676 192 665 142" stroke-width="1"/>' +
      "</g>";
    s += '<g fill="#A8B3A5" opacity=".45">' +
      '<circle cx="86" cy="252" r="2.2"/><circle cx="280" cy="125" r="2.2"/>' +
      '<circle cx="470" cy="252" r="2.2"/><circle cx="602" cy="94" r="2.2"/>' +
      '<circle cx="246" cy="392" r="2.2"/><circle cx="544" cy="372" r="2.2"/>' +
      "</g>";
    s += '<g font-family="Microsoft YaHei, sans-serif" font-size="10" fill="#8D9A90" opacity=".72">' +
      '<text x="172" y="103">王家坳</text><text x="368" y="72">李家湾</text>' +
      '<text x="300" y="342">后山</text><text x="636" y="104">镇区</text>' +
      '<text x="92" y="410">河湾</text><text x="640" y="420">赵家坪</text>' +
      "</g>";
    s += "</g>";

    // 指北针
    s += '<g transform="translate(748, 52)" opacity=".86">' +
      '<circle r="21" fill="rgba(255,253,248,.9)" stroke="#C7BDA8"/>' +
      '<path d="M0 -13 L4 3 L0 0 L-4 3 Z" fill="#4E8F5F"/>' +
      '<text y="15" text-anchor="middle" font-family="Consolas, monospace" font-size="9" fill="#5F6C62">N</text>' +
      "</g>";

    nodes.forEach(function (n) {
      var pos = MAP_POS[n.id];
      if (!pos) return;
      var lv = nodeLevel(n);
      var sc = STATE_HEX[lv] || STATE_HEX.normal;
      var p = produce(n.goods);
      var shortName = n.name.length > 7 ? n.name.slice(0, 6) + "…" : n.name;
      var labelW = Math.max(58, shortName.length * 10 + 16);
      var scoreText = n.online ? n.latest.score.toFixed(2) : "离线";
      var titleText = n.name + " · " + (LEVEL[lv] || lv) +
        (n.online ? " · 风险分 " + n.latest.score.toFixed(3) : "");

      s += '<g class="pin" data-node="' + n.id + '" transform="translate(' + pos[0] + "," + pos[1] + ')">';
      s += "<title>" + esc(titleText) + "</title>";
      if (lv === "alert" || lv === "critical") {
        s += '<circle class="pulse" r="27" fill="none" stroke="' + sc + '" stroke-width="2"/>';
      }
      s += '<circle class="map-halo" r="24" fill="' + sc + '" opacity=".12"/>';
      s += '<circle class="disc" r="18" fill="#FFFDF8" stroke="' + sc + '" stroke-width="2.2"/>';
      s += '<svg x="-10" y="-10" width="20" height="20" viewBox="0 0 32 32">' +
        glyphInner(p.key, p.color) + "</svg>";
      s += '<circle cx="13" cy="-13" r="4" fill="' + sc + '" stroke="#FFFDF8" stroke-width="1.5"/>';
      s += '<g transform="translate(21,-19)">' +
        '<rect x="-3" y="-9" width="36" height="16" rx="3" fill="rgba(255,253,248,.92)" stroke="' + sc + '" stroke-opacity=".45"/>' +
        '<text x="15" y="2" text-anchor="middle" font-family="Consolas, monospace" font-size="10" fill="' + sc + '">' +
        esc(scoreText) + "</text></g>";
      s += '<g transform="translate(0,27)">' +
        '<rect x="' + (-labelW / 2) + '" y="0" width="' + labelW +
          '" height="18" rx="3" fill="rgba(255,253,248,.93)" stroke="' + sc + '" stroke-opacity=".35"/>' +
        '<text y="13" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="10" fill="#2C362F">' +
        esc(shortName) + "</text></g>";
      s += "</g>";
    });

    return s + "</svg>";
  }

  function liveItem(k, v, unit) {
    return '<span class="li"><span class="k">' + esc(k) + '</span><span class="v">' +
      esc(v) + "</span>" + (unit ? '<span class="u">' + esc(unit) + "</span>" : "") + "</span>";
  }

  // 连接真实设备后显示；只代表 /api/status 的一帧，不替换演示数据。
  function liveStrip() {
    var s = state.live;
    if (!s) return "";
    var fanA = "—", fanOk = false;
    if (s.fanSenseOk && s.fanValid) {
      fanA = (Number(s.fanMa || 0) / 1000).toFixed(2);
      fanOk = true;
    }
    var gMask = Number(s.grainMask || 0);
    var g = [0, 1, 2].map(function (i) {
      return (gMask & (1 << i)) ? Number(s["grainT" + (i + 1)]).toFixed(1) : "—";
    }).join(" / ");
    var notes = [];
    if (s.doorDisturbed) notes.push("仓门扰动窗口，状态机暂停");
    if (s.fanSenseOk && !s.fanValid) notes.push("风机电流读数无效");
    if (s.fanNoCurrent) notes.push("风机有指令但无电流");
    if (s.ineffective) notes.push("干预 2 小时无改善");
    if (s.interlock) notes.push("执行器联锁");
    notes.push("地图、排名与统计仍为演示数据");
    return '<div class="live-strip">' +
      '<div class="lh"><span class="t">实机读数</span><span class="m">' +
        (s.role === "node" ? "节点" : "网关") + " #" + esc(s.nodeId || "") +
        (s.ip ? " · " + esc(s.ip) : "") + " · 每 3 秒</span></div>" +
      '<div class="lg">' +
        '<span class="li"><span class="k">状态</span>' + mark(s.state || "normal") + "</span>" +
        liveItem("风险分", Number(s.score || 0).toFixed(3)) +
        liveItem("温度", Number(s.t || 0).toFixed(1), "℃") +
        liveItem("湿度", Number(s.rh || 0).toFixed(0), "%") +
        liveItem("tVOC", Math.round(Number(s.tvoc || 0)), "ppb") +
        liveItem("仓门", s.doorOpen ? "开" : "关") +
        liveItem("风机电流", fanA, fanOk ? "A" : "") +
        liveItem("粮堆温度", g, "℃") +
      "</div>" +
      '<div class="ln' + (s.fanNoCurrent ? " bad" : "") + '">' + esc(notes.join(" · ")) + "</div>" +
      "</div>";
  }

  function weatherBar(nodes) {
    var o = D.outdoor, oi = o.ts.length - 1;
    var t = o.temp[oi], h = o.rh[oi];
    var online = nodes.filter(function (n) { return n.online; });
    var cnt = { ok: 0, warn: 0, bad: 0 };
    online.forEach(function (n) { cnt[ventFor(n).level]++; });
    return '<div class="weather-bar">' +
      '<div class="wb-main"><span class="wb-k">片区室外</span>' +
        "<b>" + t.toFixed(1) + "℃</b><span>" + h.toFixed(0) + "%RH</span>" +
        '<span class="wb-sub">露点 ' + dewPoint(t, h).toFixed(1) + "℃ · 含湿量 " +
          absHum(t, h).toFixed(1) + " g/m³</span></div>" +
      '<div class="wb-counts">' +
        '<span class="vc-ok">通风适宜 ' + cnt.ok + "</span>" +
        '<span class="vc-warn">谨慎 ' + cnt.warn + "</span>" +
        '<span class="vc-bad">不宜 ' + cnt.bad + "</span>" +
      "</div>" +
      '<span class="wb-note">室外为演示示意 · 按室内外含湿量差判定</span>' +
      "</div>";
  }

  // ---------------------------------------------------------------- 概览
  function pctOf(v, total, digits) {
    if (!total) return "0.0%";
    var d = (digits == null) ? 1 : digits;
    return ((v / total) * 100).toFixed(d) + "%";
  }

  function nodeCounts(nodes) {
    var c = { normal: 0, critical: 0, alert: 0, calibrating: 0, fault: 0, offline: 0 };
    nodes.forEach(function (n) {
      var lv = nodeLevel(n);
      if (c[lv] == null) c[lv] = 0;
      c[lv]++;
    });
    return c;
  }

  function donutSvg(parts, center, label, cls) {
    var total = 0;
    parts.forEach(function (p) { total += p.value; });
    if (total <= 0) total = 1;
    var R = 44, C = 2 * Math.PI * R, off = 0;
    var segs = "";
    parts.forEach(function (p) {
      var frac = p.value / total;
      if (frac <= 0) return;
      var len = C * frac;
      var start = -90 + (off / C) * 360;
      segs += '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="' + p.color +
        '" stroke-width="12" stroke-dasharray="' + len.toFixed(2) + " " + C.toFixed(2) +
        '" transform="rotate(' + start.toFixed(2) + ' 60 60)"/>';
      off += len;
    });
    return '<svg class="donut' + (cls ? " " + cls : "") +
      '" viewBox="0 0 120 120" role="img" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="rgba(44,54,47,.12)" stroke-width="12"/>' +
      segs +
      '<text class="donut-num" x="60" y="58" text-anchor="middle">' + esc(center) + "</text>" +
      '<text class="donut-lab" x="60" y="76" text-anchor="middle">' + esc(label) + "</text>" +
      "</svg>";
  }

  function donutLegend(parts, total) {
    return '<div class="dlegend">' + parts.map(function (p) {
      return '<div class="dlrow"><i style="background:' + p.color + '"></i>' +
        '<span class="dln">' + esc(p.label) + '</span>' +
        '<span class="dlv">' + p.value + '<em>' + pctOf(p.value, total, 1) + "</em></span></div>";
    }).join("") + "</div>";
  }

  function dpanelHead(title, meta, extra) {
    return '<div class="dpanel-h"><span class="dpanel-title">' + title + "</span>" +
      (meta ? '<span class="dpanel-meta">' + meta + "</span>" : "") +
      (extra || "") + "</div>";
  }

  function dashKpi(value, label, sub, cls, unit) {
    return '<div class="kpi' + (cls ? " " + cls : "") + '">' +
      '<div class="kpi-v">' + value + (unit ? "<small>" + unit + "</small>" : "") + "</div>" +
      '<div class="kpi-k">' + label + "</div>" +
      '<div class="kpi-s">' + sub + "</div></div>";
  }

  function meterList(items) {
    return '<div class="meter-list">' + items.map(function (it) {
      var w = Math.max(0, Math.min(100, it.pct));
      return '<div class="meter-row"><span class="meter-k">' + esc(it.label) + "</span>" +
        '<span class="meter-track"><i style="width:' + w.toFixed(1) + "%;background:" + it.color + '"></i></span>' +
        '<span class="meter-v">' + it.value + "</span></div>";
    }).join("") + "</div>";
  }

  function hbarRows(items, total) {
    return '<div class="hbars">' + items.map(function (it) {
      var w = total ? Math.max(0, Math.min(100, it.value / total * 100)) : 0;
      return '<div class="hbar-row"><span class="hbar-k">' + esc(it.label) + "</span>" +
        '<span class="hbar-track"><i style="width:' + w.toFixed(1) + "%;background:" + it.color + '"></i></span>' +
        '<span class="hbar-v">' + it.value + "<em>" + pctOf(it.value, total, 0) + "</em></span></div>";
    }).join("") + "</div>";
  }

  function weekBuckets() {
    var online = state.nodes.filter(function (n) { return n.online; });
    if (!online.length) return [];
    var start = online[0].weekly.ts[0];
    var DAY = 86400000;
    var buckets = [];
    for (var d = 0; d < 7; d++) buckets.push({ c: 0, a: 0, ts: start + d * DAY });
    online.forEach(function (n) {
      var w = n.weekly;
      for (var i = 0; i < w.ts.length; i++) {
        var st = w.state[i];
        if (st !== "critical" && st !== "alert") continue;
        var d2 = Math.floor((w.ts[i] - start) / DAY);
        if (d2 < 0 || d2 > 6) continue;
        if (st === "critical") buckets[d2].c++; else buckets[d2].a++;
      }
    });
    return buckets;
  }

  function weekBars() {
    var buckets = weekBuckets();
    var max = 1, totalC = 0, totalA = 0;
    buckets.forEach(function (b) {
      totalC += b.c; totalA += b.a;
      max = Math.max(max, b.c + b.a);
    });
    var cols = buckets.map(function (b) {
      var d = new Date(b.ts);
      var lbl = (d.getMonth() + 1) + "/" + d.getDate();
      var ch = b.c / max * 100, ah = b.a / max * 100;
      return '<div class="wcol" title="' + lbl + " 临界 " + b.c + "，告警 " + b.a + '（节点·时）">' +
        '<div class="wbars"><i class="wbar crit" style="height:' + ch.toFixed(1) + '%"></i>' +
        '<i class="wbar alert" style="height:' + ah.toFixed(1) + '%"></i></div>' +
        '<span class="wlabel">' + lbl + "</span></div>";
    }).join("");
    var peak = (totalC + totalA === 0) ? 0 : max;
    return '<div class="week-total"><span><i style="background:' + STATE_HEX.critical + '"></i>临界 ' + totalC +
      ' 节点·时</span><span><i style="background:' + STATE_HEX.alert + '"></i>告警 ' + totalA +
      ' 节点·时</span><span class="week-max">峰值 ' + peak + "</span></div>" +
      '<div class="week-cols">' + cols + "</div>";
  }

  function eventMiniList() {
    if (!state.alarms.length) return '<div class="empty-line">近 24 小时没有告警</div>';
    return '<div class="event-mini">' + state.alarms.slice(0, 3).map(function (a) {
      return '<div class="event-row" data-node="' + a.nodeId + '">' +
        '<span class="event-time">' + hm(a.time) + "</span>" +
        '<span class="event-node">' + esc(a.nodeName) + "</span>" +
        mark(a.level) + "</div>";
    }).join("") + "</div>";
  }

  function durationBars() {
    var ev = state.alarms.slice(0, 3);
    if (!ev.length) return '<div class="empty-line">暂无告警事件</div>';
    var max = 1;
    ev.forEach(function (a) { if (a.durationMin > max) max = a.durationMin; });
    return '<div class="dur-list">' + ev.map(function (a) {
      var w = a.durationMin / max * 100;
      var col = a.level === "alert" ? STATE_HEX.alert : STATE_HEX.critical;
      return '<div class="dur-row"><span class="dur-k">' + a.id + "</span>" +
        '<span class="dur-n">' + esc(a.nodeName) + "</span>" +
        '<span class="dur-track"><i style="width:' + w.toFixed(1) + "%;background:" + col + '"></i></span>' +
        '<span class="dur-v">' + a.durationMin + " 分</span></div>";
    }).join("") + "</div>";
  }

  function rankTable(nodes) {
    var evCount = {};
    state.alarms.forEach(function (a) { evCount[a.nodeId] = (evCount[a.nodeId] || 0) + 1; });
    var sorted = nodes.slice().sort(function (a, b) {
      var sa = a.online ? a.latest.score : -1;
      var sb = b.online ? b.latest.score : -1;
      if (sb !== sa) return sb - sa;
      return a.id < b.id ? -1 : 1;
    });
    var rows = sorted.map(function (n, i) {
      var lv = nodeLevel(n);
      var sc = STATE_HEX[lv] || STATE_HEX.normal;
      return '<tr data-node="' + n.id + '">' +
        '<td class="rk">' + (i + 1) + "</td>" +
        '<td class="rn"><i style="background:' + sc + '"></i>' + esc(n.name) + "</td>" +
        '<td class="rg">' + esc(n.goods) + "</td>" +
        "<td>" + mark(lv) + "</td>" +
        '<td class="num">' + (n.online ? n.latest.score.toFixed(3) : "—") + "</td>" +
        '<td class="num">' + (evCount[n.id] || 0) + "</td></tr>";
    }).join("");
    return '<table class="dtable"><thead><tr><th style="width:32px">排名</th><th>仓储节点</th>' +
      '<th style="width:48px">品类</th><th style="width:78px">状态</th>' +
      '<th class="num" style="width:54px">风险分</th><th class="num" style="width:38px">事件</th>' +
      "</tr></thead><tbody>" + rows + "</tbody></table>";
  }

  function mapFooter(nodes) {
    var o = D.outdoor, oi = o.ts.length - 1;
    var t = o.temp[oi], h = o.rh[oi];
    var cnt = { ok: 0, warn: 0, bad: 0 };
    nodes.filter(function (n) { return n.online; }).forEach(function (n) {
      cnt[ventFor(n).level]++;
    });
    return '<div class="map-legend">' +
      '<span><i style="background:' + STATE_HEX.normal + '"></i>正常</span>' +
      '<span><i style="background:' + STATE_HEX.critical + '"></i>临界</span>' +
      '<span><i style="background:' + STATE_HEX.alert + '"></i>腐败早期</span>' +
      '<span><i style="background:' + STATE_HEX.offline + '"></i>离线</span>' +
      '<span class="map-note">位置为示意 · 演示数据</span></div>' +
      '<div class="map-weather">片区室外 <b>' + t.toFixed(1) + "℃</b> / <b>" + h.toFixed(0) +
      "%</b> · 露点 " + dewPoint(t, h).toFixed(1) + "℃ · 通风 " +
      '<span class="vc-ok">适宜 ' + cnt.ok + '</span><span class="vc-warn">谨慎 ' + cnt.warn +
      '</span><span class="vc-bad">不宜 ' + cnt.bad + "</span></div>";
  }

  function renderOverview() {
    var nodes = state.nodes;
    var counts = nodeCounts(nodes);
    var online = nodes.filter(function (n) { return n.online; });
    var offline = counts.offline || 0;
    var critical = counts.critical || 0;
    var alert = counts.alert || 0;
    var risky = critical + alert;
    var villages = {}, goods = {}, capacity = 0;
    nodes.forEach(function (n) {
      villages[n.village] = 1;
      goods[n.goods] = 1;
      capacity += parseFloat(n.capacity) || 0;
    });
    var villageCount = Object.keys(villages).length;
    var goodsCount = Object.keys(goods).length;
    var lowBattery = nodes.filter(function (n) { return n.batteryMv < 3500; }).length;
    var onlinePct = nodes.length ? (online.length / nodes.length * 100).toFixed(1) : "0.0";
    var events = state.alarms;
    var openCount = events.filter(function (a) { return a.outcome === "open"; }).length;
    var escalatedCount = events.filter(function (a) { return a.outcome === "escalated"; }).length;
    var recoveredCount = events.filter(function (a) { return a.outcome === "recovered"; }).length;
    var alertEvents = events.filter(function (a) { return a.level === "alert"; }).length;
    var criticalEvents = events.filter(function (a) { return a.level === "critical"; }).length;
    var maxDur = 0, sumDur = 0;
    events.forEach(function (a) { maxDur = Math.max(maxDur, a.durationMin); sumDur += a.durationMin; });
    var avgDur = events.length ? Math.round(sumDur / events.length) : 0;
    var closeRate = events.length ? Math.round((events.length - openCount) / events.length * 100) : 100;
    var ls = labelStats();
    var riskParts = [
      { label: "正常", value: counts.normal || 0, color: STATE_HEX.normal },
      { label: "临界", value: critical, color: STATE_HEX.critical },
      { label: "腐败早期", value: alert, color: STATE_HEX.alert },
      { label: "离线", value: offline, color: STATE_HEX.offline }
    ];
    if (counts.calibrating) riskParts.push({ label: "标定中", value: counts.calibrating, color: STATE_HEX.calibrating });
    if (counts.fault) riskParts.push({ label: "传感器故障", value: counts.fault, color: STATE_HEX.fault });
    var labelParts = [
      { label: "确认异常", value: ls.confirmed, color: STATE_HEX.alert },
      { label: "误报", value: ls.wrong, color: STATE_HEX.normal },
      { label: "待查", value: ls.unsure, color: STATE_HEX.critical },
      { label: "未标注", value: ls.pending, color: STATE_HEX.offline }
    ];
    var confirmPct = ls.labeled ? Math.round(ls.confirmed / ls.labeled * 100) : 0;
    var kpis = [
      dashKpi(nodes.length, "仓储节点", "已接入", "k-green", ""),
      dashKpi(risky, "当前预警", "临界 " + critical + " · 腐败 " + alert, "k-amber", ""),
      dashKpi(alert, "高风险", "腐败早期", "k-red", ""),
      dashKpi(villageCount, "涉及乡村", "片区仓点", "k-cyan", ""),
      dashKpi(capacity.toFixed(1), "总仓容", goodsCount + " 个品类", "k-brown", "t"),
      dashKpi(onlinePct, "在线率", online.length + "/" + nodes.length + " 在线", "k-green", "%")
    ].join("");

    return '<div class="dash">' +
      '<aside class="dash-left">' +
        '<section class="dpanel">' + dpanelHead("风险分布", nodes.length + " 个节点") +
          '<div class="dpanel-b d-split">' +
            '<div class="donut-wrap">' + donutSvg(riskParts, nodes.length, "仓储节点") + "</div>" +
            donutLegend(riskParts, nodes.length) +
          "</div></section>" +
        '<section class="dpanel">' + dpanelHead("近7日风险时段", "节点 · 小时") +
          '<div class="dpanel-b">' + weekBars() + "</div></section>" +
        '<section class="dpanel">' + dpanelHead("设备监测", "在线率 " + onlinePct + "%") +
          '<div class="dpanel-b d-split">' +
            '<div class="donut-wrap">' + donutSvg([
              { label: "在线", value: online.length, color: STATE_HEX.normal },
              { label: "离线", value: offline, color: STATE_HEX.offline }
            ], online.length + "/" + nodes.length, "在线") + "</div>" +
            meterList([
              { label: "在线节点", value: online.length, pct: nodes.length ? online.length / nodes.length * 100 : 0, color: STATE_HEX.normal },
              { label: "离线节点", value: offline, pct: nodes.length ? offline / nodes.length * 100 : 0, color: STATE_HEX.offline },
              { label: "低电量", value: lowBattery, pct: nodes.length ? lowBattery / nodes.length * 100 : 0, color: STATE_HEX.critical },
              { label: "需处置", value: risky, pct: nodes.length ? risky / nodes.length * 100 : 0, color: STATE_HEX.alert }
            ]) +
          "</div></section>" +
      "</aside>" +
      '<section class="dash-center">' +
        liveStrip() +
        '<div class="kpi-row">' + kpis + "</div>" +
        '<section class="dpanel map-card">' + dpanelHead("片区仓储分布", "点击仓点查看节点") +
          '<div class="map-wrap">' + mapSvg(nodes) + "</div>" +
          '<div class="map-foot">' + mapFooter(nodes) + "</div></section>" +
        '<section class="dpanel rank-card">' +
          dpanelHead("仓储风险排名", "按当前风险分", '<a class="dpanel-link" href="#nodes">全部节点</a>') +
          '<div class="rank-wrap">' + rankTable(nodes) + "</div></section>" +
      "</section>" +
      '<aside class="dash-right">' +
        '<section class="dpanel">' + dpanelHead("事件台账", events.length + " 条", '<a class="dpanel-link" href="#alarms">全部</a>') +
          '<div class="dpanel-b">' +
            '<div class="dpanel-total"><b>' + events.length + '</b><span>近 24 小时事件</span><em>未闭环 ' + openCount + "</em></div>" +
            hbarRows([
              { label: "临界", value: criticalEvents, color: STATE_HEX.critical },
              { label: "腐败早期", value: alertEvents, color: STATE_HEX.alert }
            ], events.length) +
            eventMiniList() +
          "</div></section>" +
        '<section class="dpanel">' + dpanelHead("现场标注", "已标注 " + ls.labeled + "/" + events.length) +
          '<div class="dpanel-b d-split">' +
            '<div class="donut-wrap">' + donutSvg(labelParts, confirmPct + "%", "确认占比") + "</div>" +
            donutLegend(labelParts, events.length) +
          "</div></section>" +
        '<section class="dpanel">' + dpanelHead("处置时长", "最长 " + maxDur + " 分") +
          '<div class="dpanel-b">' + durationBars() +
            '<div class="dur-status">' +
              '<span><i style="background:' + STATE_HEX.critical + '"></i>已升级 ' + escalatedCount + '</span>' +
              '<span><i style="background:' + STATE_HEX.alert + '"></i>未闭环 ' + openCount + '</span>' +
              '<span><i style="background:' + STATE_HEX.normal + '"></i>已恢复 ' + recoveredCount + "</span>" +
            "</div>" +
            '<div class="dur-stats"><span>平均 <b>' + avgDur + "</b> 分</span>" +
            '<span>闭环率 <b>' + closeRate + "%</b></span></div>" +
          "</div></section>" +
      "</aside>" +
    "</div>";
  }

  // ---------------------------------------------------------------- 节点列表
  // ---------------------------------------------------------------- 剩余时间预测
  // 用最近两小时的评分做最小二乘拟合，线性外推到下一个阈值。
  // 刻意不做"曲线外推"：样本只有两小时，二次项外推等于编数字。
  function etaFor(n) {
    if (!n.online) return { kind: "off", label: "设备离线" };
    var s = n.series.score, ts = n.series.ts, N = s.length;
    var last = s[N - 1];
    if (last >= 0.85) return { kind: "above", label: "已处于腐败早期" };
    var target = last >= 0.65 ? 0.85 : 0.65;

    var from = Math.max(0, N - 120);
    var t0 = ts[from], sx = 0, sy = 0, sxx = 0, sxy = 0, cnt = 0;
    for (var i = from; i < N; i++) {
      var x = (ts[i] - t0) / 60000;
      sx += x; sy += s[i]; sxx += x * x; sxy += x * s[i];
      cnt++;
    }
    var den = cnt * sxx - sx * sx;
    var slope = den > 1e-9 ? (cnt * sxy - sx * sy) / den : 0;

    if (slope <= 1e-5) return { kind: "flat", label: "近 2 小时趋势平稳" };
    var minutes = (target - last) / slope;
    if (!isFinite(minutes) || minutes > 24 * 60) {
      return { kind: "far", label: "24 小时内不会进入" + (target === 0.85 ? "报警" : "临界") };
    }
    var h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
    return {
      kind: "eta",
      minutes: minutes,
      label: "约 " + (h > 0 ? h + " 小时 " + m + " 分钟" : m + " 分钟") + "后进入" +
        (target === 0.85 ? "报警" : "临界")
    };
  }

  // ---------------------------------------------------------------- 群体基线
  // 同一品类的节点本底（baseline）应在一个量级。差得太大，要么是安装环境
  // 脏（进气口积尘、靠近包装/柴油），要么是传感器漂移——先查传感器，再查粮。
  function groupBaseline() {
    var groups = {};
    state.nodes.forEach(function (n) {
      if (!groups[n.goods]) groups[n.goods] = [];
      groups[n.goods].push(n);
    });
    var out = [];
    Object.keys(groups).forEach(function (g) {
      var arr = groups[g];
      var sorted = arr.slice().sort(function (a, b) { return a.baseline - b.baseline; });
      var med = sorted.length % 2
        ? sorted[(sorted.length - 1) / 2].baseline
        : (sorted[sorted.length / 2 - 1].baseline + sorted[sorted.length / 2].baseline) / 2;
      var min = sorted[0].baseline, max = sorted[sorted.length - 1].baseline;

      var flagged = [];
      if (arr.length >= 2) {
        // 两个样本时中位数会"两边都偏"，所以只把明显偏高的那台列为可疑
        if (arr.length === 2) {
          if (max / Math.max(min, 1) > 1.6) {
            flagged.push(sorted[sorted.length - 1]);
          }
        } else {
          arr.forEach(function (n) {
            if (n.baseline > med * 1.5 || n.baseline < med * 0.67) flagged.push(n);
          });
        }
      }
      out.push({
        goods: g, nodes: arr, median: med, flagged: flagged,
        comparable: arr.length >= 2
      });
    });
    out.sort(function (a, b) { return b.flagged.length - a.flagged.length || b.nodes.length - a.nodes.length; });
    return out;
  }

  function baselineVerdict(n) {
    var g = groupBaseline().filter(function (x) { return x.goods === n.goods; })[0];
    if (!g || !g.comparable) return { ok: true, text: "同类样本不足，暂不比较", ratio: null };
    var ratio = n.baseline / g.median;
    var hi = g.flagged.indexOf(n) >= 0;
    if (hi) return { ok: false, text: "偏高（同类中位 " + Math.round(g.median) + " ppb，本机 " +
      Math.round(n.baseline) + " ppb，约 " + ratio.toFixed(2) + "×）", ratio: ratio };
    if (ratio < 0.67) return { ok: true, text: "偏低（同类中位 " + Math.round(g.median) +
      " ppb，本机 " + Math.round(n.baseline) + " ppb，约 " + ratio.toFixed(2) +
      "×；样本少，未列为可疑）", ratio: ratio };
    return { ok: true, text: "与同类一致（同类中位 " + Math.round(g.median) + " ppb）", ratio: ratio };
  }

  function baselineShort(n) {
    var g = groupBaseline().filter(function (x) { return x.goods === n.goods; })[0];
    if (!g || !g.comparable) return "样本不足";
    if (g.flagged.indexOf(n) >= 0) return "偏高";
    return (n.baseline / g.median) < 0.67 ? "偏低" : "一致";
  }

  function renderNodes() {
    var f = state.nodeFilter;
    var list = state.nodes.filter(function (n) {
      return f === "all" || nodeLevel(n) === f;
    });

    var counts = {
      all: state.nodes.length,
      normal: 0, critical: 0, alert: 0, offline: 0
    };
    state.nodes.forEach(function (n) { counts[nodeLevel(n)] = (counts[nodeLevel(n)] || 0) + 1; });

    function chip(key, label) {
      return '<button class="chip' + (f === key ? " active" : "") + '" data-filter="' + key + '">' +
        label + '<span class="c">' + (counts[key] || 0) + "</span></button>";
    }

    var groups = groupBaseline();
    var groupRows = groups.map(function (g) {
      var flagText = !g.comparable ? "样本不足"
        : (g.flagged.length ? g.flagged.map(function (x) {
            return x.id + "（" + Math.round(x.baseline) + " ppb）";
          }).join("、") : "—");
      var verdict = !g.comparable ? "暂不比较"
        : (g.flagged.length ? "先查进气口 / 传感器，再查粮" : "一致");
      return "<tr>" +
        "<td>" + esc(g.goods) + "</td>" +
        '<td class="num">' + g.nodes.length + "</td>" +
        '<td class="num">' + (g.comparable ? Math.round(g.median) + " ppb" : "—") + "</td>" +
        "<td>" + esc(flagText) + "</td>" +
        '<td class="' + (g.flagged.length ? "" : "muted") + '">' + verdict + "</td>" +
        "</tr>";
    }).join("");

    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">' + state.nodes.length + " 个节点 · 按状态筛选</div>" +
        "<h1>仓储节点</h1>" +
        '<p class="sub">每个节点一张卡片：上方是品类与状态，中间是当前读数，下方是 24 小时风险走势。</p>' +
      "</div></div></div>" +

      '<div class="chips">' +
        chip("all", "全部") + chip("normal", "正常") + chip("critical", "临界") +
        chip("alert", "腐败早期") + chip("offline", "离线") +
      "</div>" +

      '<div class="toolbar" style="margin-bottom:12px">' +
        '<span style="font-size:12px;color:var(--ink-3)">当前筛选 ' + list.length + " 个</span>" +
        '<span class="grow"></span>' +
        '<button class="btn ghost" id="btnExportNodes">导出 CSV</button>' +
      "</div>" +

      '<div class="cards">' + (list.map(nodeCard).join("") ||
        '<div class="empty-line">没有符合条件的节点</div>') + "</div>" +

      sec("01", "24 小时状态带", "每分钟一格 · 点击某行进入节点") +
      '<div class="chart-wrap"><canvas id="ribbon"></canvas></div>' +
      '<div class="legend">' +
        '<span><i class="sq" style="background:#D5E3D5"></i>正常</span>' +
        '<span><i class="sq" style="background:#E9B463"></i>临界</span>' +
        '<span><i class="sq" style="background:#D6553E"></i>腐败早期</span>' +
        '<span><i class="sq" style="background:repeating-linear-gradient(45deg,#EFE8D8,#EFE8D8 2px,#DDD3BF 2px,#DDD3BF 3px)"></i>离线</span>' +
      "</div>" +

      sec("02", "同品类基线对比", "同品类才可比；差异过大先查传感器，再查粮") +
      '<table class="ledger"><thead><tr>' +
        "<th>品类</th><th class=\"num\" style=\"width:64px\">节点</th>" +
        '<th class="num" style="width:120px">同类中位基线</th>' +
        "<th>偏离节点</th><th style=\"width:250px\">结论</th>" +
      "</tr></thead><tbody>" + groupRows + "</tbody></table>" +
      '<div class="note" style="margin-top:12px">两个样本时只把明显偏高的那台列为可疑；样本不足的品类不做比较。' +
        "基线持续偏高/偏低，多半是进气口积尘、安装位置靠近包装或柴油，或传感器漂移——先排查这些，再怀疑粮。</div>" +
      foot();
  }

  // ---------------------------------------------------------------- 告警
  function renderAlarms() {
    var f = state.alarmFilter;
    var list = state.alarms.filter(function (a) {
      if (f === "all") return true;
      if (f === "alert") return a.level === "alert";
      if (f === "critical") return a.level === "critical";
      if (f === "open") return a.outcome === "open";
      return true;
    });

    var counts = { all: state.alarms.length, alert: 0, critical: 0, open: 0 };
    state.alarms.forEach(function (a) {
      if (a.level === "alert") counts.alert++;
      if (a.level === "critical") counts.critical++;
      if (a.outcome === "open") counts.open++;
    });

    function chip(key, label) {
      return '<button class="chip' + (f === key ? " active" : "") + '" data-filter="' + key + '">' +
        label + '<span class="c">' + (counts[key] || 0) + "</span></button>";
    }

    var maxDur = state.alarms.reduce(function (m, a) { return Math.max(m, a.durationMin); }, 0);
    var avgDur = state.alarms.length
      ? Math.round(state.alarms.reduce(function (s, a) { return s + a.durationMin; }, 0) / state.alarms.length)
      : 0;
    var closeRate = state.alarms.length
      ? Math.round(((state.alarms.length - counts.open) / state.alarms.length) * 100)
      : 100;
    var ls = labelStats();

    var rows = list.map(function (a) {
      var oc = OUTCOME[a.outcome] || OUTCOME.open;
      return "<tr>" +
        '<td class="id">' + a.id + "</td>" +
        '<td class="num" style="text-align:left">' + fmtTime(a.time) + "</td>" +
        "<td>" + esc(a.nodeName) + "</td>" +
        "<td>" + mark(a.level) + "</td>" +
        '<td class="num">' + a.peakScore.toFixed(2) + "</td>" +
        '<td class="num">' + a.temp.toFixed(1) + "</td>" +
        '<td class="num">' + a.rh.toFixed(0) + "</td>" +
        '<td class="num">' + Math.round(a.tvoc) + "</td>" +
        '<td class="num">' + a.durationMin + " 分</td>" +
        '<td class="muted" style="font-size:12px">' + esc(a.action) + "</td>" +
        '<td style="color:' + oc.color + '">' + oc.text + "</td>" +
        '<td>' + labelBtns(a) + "</td>" +
        "</tr>";
    }).join("");

    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">近 24 小时 · 本地判定产生</div>' +
        "<h1>告警台账</h1>" +
        '<p class="sub">进入临界需连续 2 次越过 0.65，进入腐败早期需连续 3 次越过 0.85，状态最短驻留 60 秒。</p>' +
      "</div></div></div>" +

      '<div class="figures">' +
        fig(state.alarms.length, "事件总数") +
        fig(counts.open, "未闭环", counts.open ? "bad" : "") +
        fig(counts.alert, "腐败早期", counts.alert ? "bad" : "") +
        fig(closeRate, "闭环率", "", "%") +
        fig(maxDur, "最长持续", "", "分") +
      "</div>" +

      '<div class="chips">' +
        chip("all", "全部") + chip("alert", "腐败早期") +
        chip("critical", "临界") + chip("open", "未闭环") +
      "</div>" +

      '<div class="toolbar" style="margin-bottom:12px">' +
        '<span style="font-size:12px;color:var(--ink-3)">当前筛选 ' + list.length +
          " 条 · 平均持续 " + avgDur + " 分钟 · 已标注 " + ls.labeled + "/" + ls.total +
          "（确认 " + ls.confirmed + " · 误报 " + ls.wrong + " · 待查 " + ls.unsure + "）</span>" +
        '<span class="grow"></span>' +
        '<button class="btn ghost" id="btnExportAlarms">导出 CSV</button>' +
      "</div>" +

      '<table class="ledger"><thead><tr>' +
        '<th style="width:58px">编号</th><th style="width:96px">时间</th><th>节点</th>' +
        '<th style="width:88px">级别</th><th class="num" style="width:58px">峰值分</th>' +
        '<th class="num" style="width:52px">温度</th><th class="num" style="width:52px">湿度</th>' +
        '<th class="num" style="width:62px">tVOC</th><th class="num" style="width:64px">持续</th>' +
        "<th>自动处置</th><th style=\"width:66px\">结局</th><th style=\"width:122px\">现场打标</th>" +
      "</tr></thead><tbody>" + (rows || '<tr><td class="empty" colspan="12">没有符合条件的记录</td></tr>') +
      "</tbody></table>" +

      sec("01", "关于口径", "") +
      '<div class="note">「持续」为该级别连续保持的分钟数。「已恢复」表示风险分回落到退出阈值以下；' +
        "「已升级」表示临界进一步恶化成腐败早期——这两者不能混记，后者说明干预没压住。<br>" +
        "「现场打标」是人工判断，不是模型输出：确认＝现场确有变质迹象，误报＝核实无异常，待查＝未定。" +
        "标注保存在本机，可在「对照」页汇总与导出；被标成误报只能说明这一次没有对应到现场异常，不等于传感器坏了。</div>" + foot();
  }

  // ---------------------------------------------------------------- 标注与对照
  function nodeMetrics(n) {
    var s = n.series, N = s.ts.length;
    var sum = 0, max = 0, riskMin = 0, hiRh = 0, ratioSum = 0;
    for (var i = 0; i < N; i++) {
      sum += s.score[i];
      if (s.score[i] > max) max = s.score[i];
      if (s.state[i] === "critical" || s.state[i] === "alert") riskMin++;
      if (s.rh[i] >= 80) hiRh++;
      ratioSum += s.tvoc[i] / Math.max(n.baseline, 1);
    }
    var evs = state.alarms.filter(function (a) { return a.nodeId === n.id; });
    var confirmed = 0, wrong = 0, unsure = 0, pending = 0;
    evs.forEach(function (a) {
      var l = state.labels[a.id];
      if (!l) pending++;
      else if (l.v === "true") confirmed++;
      else if (l.v === "false") wrong++;
      else unsure++;
    });
    return {
      avg: sum / N, max: max, riskMin: riskMin, hiRh: hiRh,
      ratio: ratioSum / N, events: evs.length,
      confirmed: confirmed, wrong: wrong, unsure: unsure, pending: pending
    };
  }

  function renderCompare() {
    var ls = labelStats();
    var a = state.nodes.filter(function (x) { return x.id === state.compareA; })[0] || state.nodes[0];
    var b = state.nodes.filter(function (x) { return x.id === state.compareB; })[0] || state.nodes[1] || state.nodes[0];
    var ma = nodeMetrics(a), mb = nodeMetrics(b);
    var same = a.id !== b.id && a.goods === b.goods;

    function opts(cur) {
      return state.nodes.map(function (n) {
        return '<option value="' + n.id + '"' + (n.id === cur ? " selected" : "") + ">" +
          n.id + " · " + esc(n.name) + " · " + esc(n.goods) + "</option>";
      }).join("");
    }

    var labelRows = state.alarms.map(function (a2) {
      var oc = OUTCOME[a2.outcome] || OUTCOME.open;
      return "<tr>" +
        '<td class="id">' + a2.id + "</td>" +
        '<td class="num" style="text-align:left">' + fmtTime(a2.time) + "</td>" +
        "<td>" + esc(a2.nodeName) + "</td>" +
        "<td>" + mark(a2.level) + "</td>" +
        '<td class="num">' + a2.peakScore.toFixed(2) + "</td>" +
        '<td class="muted" style="font-size:12px">' + esc(a2.action) + "</td>" +
        '<td style="color:' + oc.color + ';font-size:11px">' + oc.text + "</td>" +
        '<td>' + labelBtns(a2) + "</td>" +
        "</tr>";
    }).join("");

    function labelCell(m) {
      return "确认 " + m.confirmed + " / 误报 " + m.wrong + " / 待查 " + m.unsure +
        (m.pending ? " / 未标 " + m.pending : "");
    }

    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">一键打标 · 同品类并排对照</div>' +
        "<h1>对照与标注</h1>" +
        '<p class="sub">先给告警事件打上现场标签，再把两个同品类的仓放在一起看。' +
          "单条标签只代表一次现场核实，不能自动当成模型准确率。</p>" +
      "</div></div></div>" +

      sec("01", "一键打标", "点一下即保存 · 只存在本机") +
      '<div class="figures">' +
        fig(ls.labeled, "已标注 / 共 " + ls.total + " 条", "") +
        fig(ls.confirmed, "确认异常", ls.confirmed ? "bad" : "") +
        fig(ls.wrong, "误报", ls.wrong ? "good" : "") +
        fig(ls.unsure, "待查", ls.unsure ? "warn" : "") +
        fig(ls.falseRate === null ? "—" : ls.falseRate,
          "误报率（确认+误报为分母）", ls.falseRate ? "warn" : "",
          ls.falseRate === null ? "" : "%") +
      "</div>" +
      '<div class="toolbar" style="margin:12px 0 10px">' +
        '<span style="font-size:12px;color:var(--ink-3)">演示预置 3 条：2 条确认、1 条待查；按钮可覆盖。</span>' +
        '<span class="grow"></span>' +
        '<button class="btn ghost" id="btnExportLabels">导出标注 CSV</button>' +
      "</div>" +
      '<table class="ledger"><thead><tr>' +
        '<th style="width:58px">编号</th><th style="width:96px">时间</th><th>节点</th>' +
        '<th style="width:88px">级别</th><th class="num" style="width:58px">峰值分</th>' +
        "<th>自动处置</th><th style=\"width:64px\">结局</th>" +
        '<th style="width:140px">现场打标</th>' +
      "</tr></thead><tbody>" +
        (labelRows || '<tr><td class="empty" colspan="8">没有可标注的事件</td></tr>') +
      "</tbody></table>" +
      '<div class="note" style="margin-top:12px">「确认」＝现场确有变质迹象，录入后可作为监督标签；' +
        "「误报」＝现场核实无异常；「待查」＝还没看。误报率的分母只算已确认+误报，待查不计入。" +
        "单仓、单次的标签样本很小，不要在答辩里把它说成“准确率”。</div>" +

      sec("02", "对照实验", "同一时间段、两个同品类仓并排；这是观察性对照，不是随机试验") +
      '<div class="cmp-pickers">' +
        '<div class="field"><label>对照 A</label><div class="line"><select id="cmpA">' + opts(a.id) + "</select></div></div>" +
        '<div class="field"><label>对照 B</label><div class="line"><select id="cmpB">' + opts(b.id) + "</select></div></div>" +
      "</div>" +
      (!same
        ? '<div class="note warn-note" style="margin-bottom:10px">' +
            (a.id === b.id ? "当前选了同一个节点，请换成两个不同的仓。"
              : "两仓品类不同（" + esc(a.goods) + " / " + esc(b.goods) + "），只能看曲线，不能当作同品类对照。") +
          "</div>"
        : "") +
      '<div class="chart-wrap"><canvas id="chartCmp"></canvas></div>' +
      '<div class="legend">' +
        '<span><i style="border-color:#4E8F5F"></i>' + a.id + " " + esc(a.name) + "</span>" +
        '<span><i style="border-color:#5B93B8"></i>' + b.id + " " + esc(b.name) + "</span>" +
        '<span><i style="border-color:#E0933C;border-top-style:dashed"></i>临界 0.65</span>' +
        '<span><i style="border-color:#D6553E;border-top-style:dashed"></i>报警 0.85</span>' +
      "</div>" +

      '<div class="cmp-summary">' +
        (same
          ? "同为 <b>" + esc(a.goods) + "</b>：24 小时平均风险分 " + ma.avg.toFixed(3) + " / " + mb.avg.toFixed(3) +
            "，风险时段 " + ma.riskMin + " / " + mb.riskMin + " 分钟；" +
            "已确认事件 " + ma.confirmed + " / " + mb.confirmed + " 条。"
          : "两仓当前不构成同品类对照，下方数字只看各自水平。") +
      "</div>" +
      '<table class="ledger" style="margin-top:12px"><thead><tr>' +
        "<th>指标</th><th>" + a.id + " " + esc(a.name) + "</th>" +
        "<th>" + b.id + " " + esc(b.name) + "</th>" +
      "</tr></thead><tbody>" +
        "<tr><td>当前状态</td><td>" + mark(nodeLevel(a)) + "</td><td>" + mark(nodeLevel(b)) + "</td></tr>" +
        '<tr><td>当前风险分</td><td class="num">' + (a.online ? a.latest.score.toFixed(3) : "—") +
          '</td><td class="num">' + (b.online ? b.latest.score.toFixed(3) : "—") + "</td></tr>" +
        '<tr><td>24h 平均 / 最高</td><td class="num">' + ma.avg.toFixed(3) + " / " + ma.max.toFixed(2) +
          '</td><td class="num">' + mb.avg.toFixed(3) + " / " + mb.max.toFixed(2) + "</td></tr>" +
        '<tr><td>24h 临界+告警分钟</td><td class="num">' + ma.riskMin +
          '</td><td class="num">' + mb.riskMin + "</td></tr>" +
        '<tr><td>24h 高湿（RH≥80%）分钟</td><td class="num">' + ma.hiRh +
          '</td><td class="num">' + mb.hiRh + "</td></tr>" +
        '<tr><td>24h tVOC / 本底 均值</td><td class="num">' + ma.ratio.toFixed(2) + "×" +
          '</td><td class="num">' + mb.ratio.toFixed(2) + "×" + "</td></tr>" +
        '<tr><td>24h 状态迁移事件</td><td class="num">' + ma.events +
          '</td><td class="num">' + mb.events + "</td></tr>" +
        "<tr><td>事件标注</td><td>" + labelCell(ma) + "</td><td>" + labelCell(mb) + "</td></tr>" +
      "</tbody></table>" +
      '<div class="note" style="margin-top:12px"><b>因果边界：</b>两仓的品类、本底基线、入库时间、开关门次数都不同，' +
        "风险差不能直接归因于“有没有通风”。这里用并排时间序列找差异，想回答“通风有没有用”，需要事先定一组不干预的对照仓，" +
        "并把两组的本底、装粮量、门窗状态记录下来。对照实验不生产数据，只负责把问题问清楚。</div>" +
      foot();
  }

  // ---------------------------------------------------------------- 周报
  function weekStats(n) {
    var w = n.weekly, N = w.score.length;
    var sum = 0, max = 0, maxT = -99, maxRh = 0, critH = 0, alertH = 0;
    for (var i = 0; i < N; i++) {
      sum += w.score[i];
      if (w.score[i] > max) max = w.score[i];
      if (w.temp[i] > maxT) maxT = w.temp[i];
      if (w.rh[i] > maxRh) maxRh = w.rh[i];
      if (w.state[i] === "critical") critH++;
      if (w.state[i] === "alert") alertH++;
    }
    var critEv = 0, alertEv = 0;
    for (var j = 1; j < N; j++) {
      if (w.state[j] === w.state[j - 1]) continue;
      if (w.state[j] === "critical") critEv++;
      else if (w.state[j] === "alert") alertEv++;
    }
    return {
      avg: sum / Math.max(N, 1), max: max, maxT: maxT, maxRh: maxRh,
      critH: critH, alertH: alertH, critEv: critEv, alertEv: alertEv
    };
  }

  function renderWeekly() {
    var nodes = state.nodes;
    var ws = nodes[0].weekly;
    var start = ws.ts[0], end = ws.ts[ws.ts.length - 1];
    var online = nodes.filter(function (n) { return n.online; });
    var critEv = 0, alertEv = 0;
    var rows = nodes.map(function (n) {
      var st = weekStats(n);
      critEv += st.critEv;
      alertEv += st.alertEv;
      var v = baselineVerdict(n);
      return '<tr data-node="' + n.id + '">' +
        '<td class="id">' + n.id + "</td>" +
        '<td><span class="name">' + esc(n.name) + "</span></td>" +
        "<td>" + esc(n.goods) + "</td>" +
        "<td>" + mark(nodeLevel(n)) + "</td>" +
        '<td class="num">' + st.avg.toFixed(3) + "</td>" +
        '<td class="num">' + st.max.toFixed(2) + "</td>" +
        '<td class="num">' + st.maxT.toFixed(1) + "℃</td>" +
        '<td class="num">' + st.maxRh.toFixed(0) + "%</td>" +
        '<td class="num">' + st.critEv + "</td>" +
        '<td class="num">' + st.alertEv + "</td>" +
        '<td class="num">' + st.alertH + " h</td>" +
        '<td style="color:' + (v.ok ? "var(--leaf)" : "var(--tomato)") + '">' +
          baselineShort(n) + "</td>" +
        "</tr>";
    }).join("");

    var avgAll = 0;
    online.forEach(function (n) { avgAll += weekStats(n).avg; });
    avgAll /= Math.max(online.length, 1);

    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">' + fmtTime(start) + " — " + fmtTime(end) + " · 按小时聚合</div>" +
        "<h1>周报</h1>" +
        '<p class="sub">近 7 天、每小时一个点汇总。演示数据由同构模型生成，可导出 CSV；接入实机后改为设备归档数据。</p>' +
      "</div></div></div>" +

      '<div class="figures">' +
        fig(nodes.length, "节点数") +
        fig(online.length, "在线", "good") +
        fig(critEv, "临界次数", critEv ? "warn" : "") +
        fig(alertEv, "告警次数", alertEv ? "bad" : "") +
        fig(avgAll.toFixed(3), "平均风险分") +
      "</div>" +

      sec("01", "全库平均风险走势", "按小时 · 仅计在线节点") +
      '<div class="chart-wrap"><canvas id="chartWeek"></canvas></div>' +
      '<div class="legend"><span><i style="border-color:#4E8F5F"></i>平均风险分</span></div>' +

      sec("02", "节点周报", "点击行进入节点详情") +
      '<div class="toolbar" style="margin-bottom:10px">' +
        '<span class="grow"></span>' +
        '<button class="btn ghost" id="btnExportWeekly">导出周报 CSV</button>' +
      "</div>" +
      '<table class="ledger"><thead><tr>' +
        '<th style="width:58px">编号</th><th>节点</th><th>品类</th><th style="width:88px">状态</th>' +
        '<th class="num" style="width:66px">平均分</th><th class="num" style="width:64px">最高分</th>' +
        '<th class="num" style="width:64px">最高温</th><th class="num" style="width:60px">最高湿</th>' +
        '<th class="num" style="width:56px">临界</th><th class="num" style="width:56px">告警</th>' +
        '<th class="num" style="width:70px">告警时长</th>' +
        '<th style="width:70px">同类基线</th>' +
      "</tr></thead><tbody>" + rows + "</tbody></table>" +
      '<div class="note" style="margin-top:12px">「临界」「告警」是本周内状态迁入的次数；「告警时长」按小时点累计。' +
        "周报由设备归档的小时均值生成，口径与 24 小时实时曲线一致，只是采样更粗。</div>" +
      foot();
  }

  function exportWeekly() {
    var head = ["编号", "节点", "品类", "平均风险", "最高风险", "最高温度", "最高湿度",
      "临界次数", "告警次数", "告警小时", "同类基线"];
    var lines = [head.join(",")];
    state.nodes.forEach(function (n) {
      var st = weekStats(n), v = baselineVerdict(n);
      lines.push([
        n.id, n.name, n.goods, st.avg.toFixed(3), st.max.toFixed(3),
        st.maxT.toFixed(1), st.maxRh.toFixed(0), st.critEv, st.alertEv, st.alertH,
        baselineShort(n)
      ].join(","));
    });
    download("驿盾-周报-" + Date.now() + ".csv", lines.join("\n"));
    toast("已导出周报");
  }

  // ---------------------------------------------------------------- 参数
  var PARAM_DEFS = [
    { key: "SCORE_ENTER_CRITICAL", label: "进入临界阈值", unit: "", step: 0.01, scale: 1,
      tip: "风险分越过此值，连续 2 次后升级为临界" },
    { key: "SCORE_ENTER_ALERT", label: "进入报警阈值", unit: "", step: 0.01, scale: 1,
      tip: "越过此值，连续 3 次后升级为腐败早期" },
    { key: "SCORE_EXIT_CRITICAL", label: "退出临界阈值", unit: "", step: 0.01, scale: 1,
      tip: "回落到此值以下，连续 3 次后降级" },
    { key: "SCORE_EXIT_ALERT", label: "退出报警阈值", unit: "", step: 0.01, scale: 1,
      tip: "回落到此值以下，连续 3 次后降级为临界" },
    { key: "RULE_RH_HIGH_PCT", label: "高湿强制升级", unit: "%RH", step: 1, scale: 1,
      tip: "湿度超过此值并持续 3 次，无视模型输出强制升级" },
    { key: "RULE_TAINT_T_C", label: "高温高湿组合 · 温度", unit: "℃", step: 1, scale: 1,
      tip: "与下一项同时满足时直接判腐败早期" },
    { key: "RULE_TAINT_RH_PCT", label: "高温高湿组合 · 湿度", unit: "%RH", step: 1, scale: 1,
      tip: "同上" },
    { key: "REPORT_PERIOD_S", label: "判定周期", unit: "秒", step: 1, scale: 1,
      tip: "每多少秒产出一条完整判定" },
    { key: "CAL_SAMPLES", label: "基线标定样本数", unit: "次", step: 1, scale: 1,
      tip: "上电后需要多少次采样才能建立本底基线" },
    { key: "FAN_MAX_CONTINUOUS_MS", label: "单次通风上限", unit: "分钟", step: 1, scale: 60000,
      tip: "超过则联锁断电并强制冷却" },
    { key: "INEFFECTIVE_WINDOW_MS", label: "干预无效判定窗", unit: "分钟", step: 1, scale: 60000,
      tip: "持续干预超过此时长且无改善，判定为需人工介入" }
  ];

  // 品类模板：给的是"起步值"，不是实验结论。换品类先套模板，再用自己的
  // 对照数据校准——软件里也把这句话写在页面上。
  var TEMPLATES = [
    { key: "rice", name: "稻谷 / 小麦", values: {
        SCORE_ENTER_CRITICAL: 0.65, SCORE_ENTER_ALERT: 0.85,
        SCORE_EXIT_CRITICAL: 0.40, SCORE_EXIT_ALERT: 0.55,
        RULE_RH_HIGH_PCT: 75, RULE_TAINT_T_C: 30, RULE_TAINT_RH_PCT: 70
      } },
    { key: "corn", name: "玉米穗", values: {
        SCORE_ENTER_CRITICAL: 0.62, SCORE_ENTER_ALERT: 0.82,
        SCORE_EXIT_CRITICAL: 0.38, SCORE_EXIT_ALERT: 0.52,
        RULE_RH_HIGH_PCT: 78, RULE_TAINT_T_C: 32, RULE_TAINT_RH_PCT: 75
      } },
    { key: "fruit", name: "果蔬（柑橘 / 苹果）", values: {
        SCORE_ENTER_CRITICAL: 0.60, SCORE_ENTER_ALERT: 0.80,
        SCORE_EXIT_CRITICAL: 0.36, SCORE_EXIT_ALERT: 0.50,
        RULE_RH_HIGH_PCT: 90, RULE_TAINT_T_C: 35, RULE_TAINT_RH_PCT: 85
      } },
    { key: "sweet", name: "薯类（甘薯）", values: {
        SCORE_ENTER_CRITICAL: 0.60, SCORE_ENTER_ALERT: 0.80,
        SCORE_EXIT_CRITICAL: 0.36, SCORE_EXIT_ALERT: 0.50,
        RULE_RH_HIGH_PCT: 88, RULE_TAINT_T_C: 30, RULE_TAINT_RH_PCT: 80
      } }
  ];

  function applyTemplate(key) {
    var t = TEMPLATES.filter(function (x) { return x.key === key; })[0];
    if (!t) return;
    saveParams(Object.assign({}, D.firmwareDefaults, t.values));
    state.template = key;
    try { localStorage.setItem("yidun.template.v1", key); } catch (e) { /* ignore */ }
    render();
    toast("已套用「" + t.name + "」模板（起步值，需按实测校准）");
  }

  function templateName() {
    var t = TEMPLATES.filter(function (x) { return x.key === state.template; })[0];
    return t ? t.name : "自定义";
  }

  function updateTemplateUI() {
    document.querySelectorAll("[data-template]").forEach(function (b) {
      b.classList.toggle("active", b.dataset.template === state.template);
    });
    var note = $("tplNote");
    if (note) {
      note.innerHTML = "当前模板：<b>" + templateName() +
        "</b>。模板给的是起步值，不是实验结论——换品类后先按自己的对照数据校准阈值。";
    }
  }

  function renderSettings() {
    var p = state.params;
    var fields = PARAM_DEFS.map(function (d) {
      var shown = d.scale === 1 ? p[d.key] : Math.round(p[d.key] / d.scale);
      return '<div class="field"><label>' + d.label + "</label>" +
        '<div class="line">' +
          '<input type="number" data-param="' + d.key + '" data-scale="' + d.scale +
          '" value="' + shown + '" step="' + d.step + '">' +
          (d.unit ? '<span class="unit">' + d.unit + "</span>" : "") +
        "</div>" +
        '<div class="tip">' + d.key + " — " + d.tip + "</div></div>";
    }).join("");

    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">对应固件 include/config.h</div>' +
        "<h1>参数</h1>" +
        '<p class="sub">改完可导出为头文件片段。这里改的是本机记录，不会自动下发到设备。</p>' +
      "</div></div></div>" +

      sec("01", "品类模板", "一键套用一组起步参数，套用后仍可逐项微调") +
      '<div class="chips" style="margin-bottom:10px">' +
        TEMPLATES.map(function (t) {
          return '<button class="chip' + (state.template === t.key ? " active" : "") +
            '" data-template="' + t.key + '">' + t.name + "</button>";
        }).join("") +
      "</div>" +
      '<div class="note" id="tplNote">当前模板：<b>' + templateName() +
        "</b>。模板给的是起步值，不是实验结论——换品类后先按自己的对照数据校准阈值。</div>" +

      sec("02", "判定与执行", "修改后自动保存在本机") +
      '<div class="form-grid">' + fields + "</div>" +

      sec("03", "config.h 片段", "") +
      '<div class="toolbar" style="margin-bottom:10px">' +
        '<button class="btn" id="btnGenHeader">生成</button>' +
        '<button class="btn ghost" id="btnCopyHeader">复制</button>' +
        '<span class="grow"></span>' +
        '<button class="btn ghost" id="btnResetParams">恢复固件默认</button>' +
      "</div>" +
      '<textarea class="code" id="headerOut" spellcheck="false" readonly ' +
        'placeholder="点击「生成」后出现 config.h 片段"></textarea>' +
      '<div class="note" style="margin-top:12px">把这段覆盖到固件的 <b>include/config.h</b> 对应位置，' +
        "重新编译烧录即可生效。换一个仓储品类通常只需要改前四行阈值与高湿规则。</div>" +

      sec("04", "接入实机", "") +
      '<div class="form-grid">' +
        '<div class="field"><label>设备地址</label><div class="line">' +
          '<input type="text" id="devIp" placeholder="192.168.4.1" value="' + esc(state.devIp || "") + '">' +
          '<button class="btn sm" id="btnConnect">连接</button>' +
        "</div>" +
        '<div class="tip">手机或电脑连上节点热点后填入节点 IP。设备头部已带 CORS，浏览器可直接读 /api/status。</div></div>' +
        '<div class="note">连接成功后，综合态势中央顶部会出现「实机读数」区块，右上角标签由「演示数据」变为「实机」。' +
          "演示数据与实机数据分开保存，不会互相覆盖。</div>" +
      "</div>" + foot();
  }

  // ---------------------------------------------------------------- 关于
  function renderAbout() {
    return '' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">版本与边界</div>' +
        "<h1>说明</h1>" +
        '<p class="sub">这套软件做了什么、没做什么，以及答辩时容易被追问的几个口径。</p>' +
      "</div></div></div>" +

      sec("01", "版本", "") +
      '<div class="kv">' +
        '<div class="row"><span class="k">上位机</span><span class="v">v' + D.version + "</span></div>" +
        '<div class="row"><span class="k">固件</span><span class="v">v1.1</span></div>' +
        '<div class="row"><span class="k">报文协议</span><span class="v">YIDUN-P2 · 65 B</span></div>' +
        '<div class="row"><span class="k">采样周期</span><span class="v">' + D.sampleIntervalS + " 秒</span></div>" +
        '<div class="row"><span class="k">数据生成</span><span class="v">' + fmtTime(D.generatedAt) + "</span></div>" +
        '<div class="row"><span class="k">依赖</span><span class="v">无</span></div>' +
      "</div>" +

      sec("02", "做了什么", "") +
      '<div class="two-col">' +
        "<div class=\"note\"><b>多仓总览。</b>一个网关下最多 32 个节点，一张图按村、按品类看风险分布；" +
          "仓储节点页的状态时间带把 24 小时压成一条色带，一眼能看出哪一台在什么时候进的临界。<br><br>" +
          "<b>单仓判读。</b>同时给出湿度补偿前后的 tVOC、风险分与阈值分区；" +
          "相平面把离散的报警变成一条轨迹，看它是不是正在往危险区跑。<br><br>" +
          "<b>告警台账。</b>本地判定产生的事件，含自动处置动作与结局。" +
          "「已升级」与「已恢复」分开记，不混成一个「处理完成」。</div>" +
        "<div class=\"note\"><b>参数下发。</b>改阈值、导出 config.h 片段，不用在代码里翻宏定义。<br><br>" +
          "<b>界面口径。</b>SGP30 给出的是 tVOC 反推的 CO₂ 等效值，不是真二氧化碳；" +
          "只有装了 SCD41 的节点才是 NDIR 真值。界面里两者分开显示，不做合并。<br><br>" +
          "<b>对照与标注。</b>告警事件可一键打上确认/误报/待查标签，同品类两仓并排看 24 小时走势；" +
          "标签存在本机，可导出 CSV，但样本量小，不做“准确率”宣传。<br><br>" +
          "<b>室外与通风。</b>按室内外绝对含湿量差和温差判适宜/谨慎/不宜，给出过去 24 小时窗口；" +
          "室外气象当前为示意数据。<br><br>" +
          "<b>现场确认。</b>确认人、时间、结果、备注落本机；状态牌可打印，语音用浏览器系统语音，离线可用性取决于本机语音包。</div>" +
      "</div>" +

      sec("03", "已知限制", "") +
      '<table class="ledger"><thead><tr>' +
        '<th style="width:36px">#</th><th style="width:190px">限制</th><th>说明</th>' +
      "</tr></thead><tbody>" +
        "<tr><td class=\"id\">1</td><td>演示数据非实测</td>" +
          "<td class=\"muted\">由物理模型与固定种子生成，可证明界面与链路，不能用于写指标。</td></tr>" +
        "<tr><td class=\"id\">2</td><td>实机接入为单节点</td>" +
          "<td class=\"muted\">接入后只显示该设备一帧实时数据；多节点汇总需要网关的 /api/nodes。</td></tr>" +
        "<tr><td class=\"id\">3</td><td>历史曲线在内存里</td>" +
          "<td class=\"muted\">刷新页面后重新生成；长期归档由设备 Flash 与 CSV 导出承担。</td></tr>" +
        "<tr><td class=\"id\">4</td><td>无账号与权限</td>" +
          "<td class=\"muted\">单机工具定位，村管员一人一机使用。</td></tr>" +
        "<tr><td class=\"id\">5</td><td>参数不落回设备</td>" +
          "<td class=\"muted\">当前只导出头文件；写入 NVS 需要设备侧开放写接口。</td></tr>" +
        "<tr><td class=\"id\">6</td><td>没有在线学习</td>" +
          "<td class=\"muted\">只有固定权重的评分、规则兜底与基线自校准，不要称「AI 自动学习」。</td></tr>" +
        "<tr><td class=\"id\">7</td><td>室外传感器未接实机</td>" +
          "<td class=\"muted\">当前室外温湿度是演示示意；实机需要网关外接室外温湿度传感器与防雨罩。</td></tr>" +
        "<tr><td class=\"id\">8</td><td>通风判定不控制风机</td>" +
          "<td class=\"muted\">当前只给适宜性判定，自动通风策略仍只看库内风险，不会因室外高湿自动暂停。</td></tr>" +
        "<tr><td class=\"id\">9</td><td>语音与状态牌是上位机能力</td>" +
          "<td class=\"muted\">语音调用浏览器/系统语音；状态牌是打印页。设备端外放模块和屏还没加。</td></tr>" +
        "<tr><td class=\"id\">10</td><td>对照不是随机试验</td>" +
          "<td class=\"muted\">两个仓的基线、入库时间、开门次数都不同；风险差不能直接当作通风的因果效果。</td></tr>" +
        "<tr><td class=\"id\">11</td><td>演示预置标签</td>" +
          "<td class=\"muted\">为展示打标流程预置了 3 条演示标签，页面有说明；实机由现场确认产生，不预置。</td></tr>" +
        "<tr><td class=\"id\">12</td><td>实机读数与演示同屏</td>" +
          "<td class=\"muted\">连接后一张图中央显示 /api/status 一帧（含门磁/电流/三路粮堆温度），但节点卡片、地图和对照分析仍是演示数据；实机多节点汇总还没接。</td></tr>" +
      "</tbody></table>" + foot();
  }

  // ---------------------------------------------------------------- 节点详情
  function annotationsFor(n) {
    var st = n.series.state, ts = n.series.ts;
    var out = [];
    for (var i = 1; i < st.length; i++) {
      if (st[i] !== st[i - 1] && (st[i] === "critical" || st[i] === "alert")) {
        var d = new Date(ts[i]);
        out.push({
          idx: i,
          label: (st[i] === "alert" ? "进入腐败早期 " : "进入临界 ") +
            pad2(d.getHours()) + ":" + pad2(d.getMinutes()),
          color: st[i] === "alert" ? "#D6553E" : "#E0933C"
        });
      }
    }
    return out;
  }

  function dewPoint(t, rh) {
    var a = 17.62, b = 243.12;
    var r = Math.max(1, Math.min(100, rh));
    var g = Math.log(r / 100) + (a * t) / (b + t);
    return (b * g) / (a - g);
  }

  function rulerSvg(v) {
    var W = 680, H = 84, L = 26, R = 30;
    var x = function (s) { return L + (W - L - R) * s; };
    var yBar = 44, hBar = 12;
    var out = '<svg class="ruler" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMinYMid meet">';

    var zones = [
      { a: 0, b: 0.65, c: "rgba(78,143,95,.14)" },
      { a: 0.65, b: 0.85, c: "rgba(224,147,60,.18)" },
      { a: 0.85, b: 1, c: "rgba(214,85,62,.20)" }
    ];
    zones.forEach(function (z) {
      out += '<rect x="' + x(z.a) + '" y="' + yBar + '" width="' + (x(z.b) - x(z.a)) +
        '" height="' + hBar + '" fill="' + z.c + '"/>';
    });
    out += '<rect x="' + x(0) + '" y="' + yBar + '" width="' + (x(1) - x(0)) +
      '" height="' + hBar + '" fill="none" stroke="#DDD3BF" stroke-width="1"/>';

    for (var i = 0; i <= 20; i++) {
      var s = i / 20;
      var xx = x(s);
      var major = i % 5 === 0;
      out += '<line x1="' + xx + '" y1="' + (yBar + hBar) + '" x2="' + xx +
        '" y2="' + (yBar + hBar + (major ? 7 : 3.5)) + '" stroke="#97A097" stroke-width="1"/>';
      if (major) {
        if (i === 15) continue;  // 0.75 与「0.85 报警」挤在一起，省掉
        var lab = i === 0 ? "0" : (i === 20 ? "1" : s.toFixed(2));
        out += '<text x="' + xx + '" y="' + (yBar + hBar + 21) + '" text-anchor="middle">' +
          lab + "</text>";
      }
    }

    out += '<text x="' + x(0.65) + '" y="' + (yBar + hBar + 21) +
      '" text-anchor="middle" fill="#E0933C">0.65 临界</text>';
    out += '<text x="' + x(0.85) + '" y="' + (yBar + hBar + 21) +
      '" text-anchor="middle" fill="#D6553E">0.85 报警</text>';

    var mx = x(v);
    out += '<line x1="' + mx + '" y1="' + (yBar - 3) + '" x2="' + mx + '" y2="' +
      (yBar + hBar + 3) + '" stroke="#2C362F" stroke-width="2"/>';
    out += '<path d="M ' + (mx - 5) + " " + (yBar - 3) + " L " + (mx + 5) + " " + (yBar - 3) +
      " L " + mx + " " + (yBar - 11) + ' Z" fill="#2C362F"/>';

    out += '<text x="' + L + '" y="18" fill="#97A097">风险分</text>';
    out += '<text x="' + (W - R) + '" y="18" text-anchor="end" fill="#2C362F">当前 ' + v.toFixed(3) + "</text>";
    return out + "</svg>";
  }

  function replayReadout(n, idx) {
    var s = n.series;
    return "<span>状态 " + mark(s.state[idx]) + "</span>" +
      "<span>风险分<b>" + s.score[idx].toFixed(3) + "</b></span>" +
      "<span>温度<b>" + s.temp[idx].toFixed(1) + "℃</b></span>" +
      "<span>湿度<b>" + s.rh[idx].toFixed(0) + "%</b></span>" +
      "<span>tVOC<b>" + Math.round(s.tvoc[idx]) + "</b></span>";
  }

  function renderNodeDetail() {
    var n = state.nodes.filter(function (x) { return x.id === state.nodeId; })[0];
    if (!n) {
      return '<div class="lede"><h1>未找到节点</h1>' +
        '<p class="sub">编号 <b>' + esc(state.nodeId || "") + "</b> 不存在。</p></div>" +
        '<a class="back" href="#nodes">← 返回节点台账</a>';
    }

    var lv = nodeLevel(n);
    var L = LEVEL[lv] || lv;
    var gap = n.latest.temp - dewPoint(n.latest.temp, n.latest.rh);
    var eta = etaFor(n);
    var verdict = baselineVerdict(n);
    var vent = ventFor(n);
    var ventCls = vent.level === "ok" ? "good" : vent.level === "warn" ? "warn" :
      vent.level === "bad" ? "bad" : "";
    var vst = n.online ? ventStats(n) : null;
    var fld = fieldOf(n);

    var events = state.alarms.filter(function (a) { return a.nodeId === n.id; });
    var evRows = events.map(function (a) {
      var oc = OUTCOME[a.outcome] || OUTCOME.open;
      var idx = n.series.ts.indexOf(a.time);
      return "<tr>" +
        '<td class="num" style="text-align:left">' + fmtTime(a.time) + "</td>" +
        "<td>" + mark(a.level) + "</td>" +
        '<td class="num">' + a.peakScore.toFixed(2) + "</td>" +
        '<td class="num">' + a.durationMin + " 分</td>" +
        '<td class="muted" style="font-size:12px">' + esc(a.action) + "</td>" +
        '<td style="color:' + oc.color + '">' + oc.text + "</td>" +
        '<td>' + labelBtns(a) + "</td>" +
        (idx >= 0
          ? '<td><button class="btn sm ghost" data-replay="' + idx + '">回放</button></td>'
          : "<td></td>") +
        "</tr>";
    }).join("");

    return '' +
      '<a class="back" href="#nodes">← 返回节点台账</a>' +
      '<div class="lede"><div class="lede-row"><div class="grow">' +
        '<div class="kicker">' + n.id + " · " + esc(n.village) + " · " + esc(n.goods) + " · " + esc(n.form) + "</div>" +
        "<h1>" + esc(n.name) + "</h1>" +
        '<p class="sub">' + mark(lv) + "　基线 " + Math.round(n.baseline) +
          " ppb　最后上报 " + relTime(n.lastReportTs) + "</p>" +
        '<div class="eta ' + eta.kind + '">' + eta.label +
          "<span>按近 2 小时趋势外推</span></div>" +
      "</div></div></div>" +

      '<div class="figures">' +
        fig(n.online ? n.latest.score.toFixed(3) : "—", "风险分",
            n.latest.state === "alert" ? "bad" : n.latest.state === "critical" ? "warn" : "") +
        fig(n.online ? n.latest.temp.toFixed(1) : "—", "温度", "", "℃") +
        fig(n.online ? n.latest.rh.toFixed(0) : "—", "相对湿度", n.latest.rh >= 75 ? "warn" : "", "%") +
        fig((n.batteryMv / 1000).toFixed(2), "电池", n.batteryMv < 3500 ? "bad" : "", "V") +
        fig(gap.toFixed(1), "露点差", gap <= 2 ? "bad" : "", "℃") +
      "</div>" +

      sec("01", "风险分刻度", "0–1 · 两处阈值") +
      rulerSvg(n.online ? n.latest.score : 0) +

      sec("02", "tVOC 与风险分", "近 24 小时 · 虚线为关闭湿度补偿后的对照") +
      '<div class="chart-wrap"><canvas id="chartVoc"></canvas></div>' +
      '<div class="legend">' +
        '<span><i style="border-color:#4E8F5F"></i>tVOC 补偿后</span>' +
        '<span><i style="border-color:#E0933C;border-top-style:dashed"></i>tVOC 未补偿</span>' +
        '<span><i style="border-color:#D6553E;border-top-style:dashed"></i>风险分（右轴）</span>' +
      "</div>" +

      sec("03", "温湿度与相平面", "左：24 小时温湿度　右：湿度 × 气体倍数") +
      '<div class="two-col">' +
        '<div class="chart-wrap"><canvas id="chartEnv"></canvas></div>' +
        '<div><div class="chart-wrap"><canvas id="chartPhase"></canvas></div>' +
          '<div class="note" style="margin-top:10px">右图每个点是一分钟。横轴是相对湿度，纵轴是 tVOC 相对自身基线的倍数。' +
          "轨迹越往右上走，越接近霉变风险区；最近两小时画成告警红。</div></div>" +
      "</div>" +

      sec("04", "室外气象与通风适宜性", "片区室外（示意） · 看含湿量差，不只看相对湿度") +
      '<div class="figures">' +
        fig(vent.tOut.toFixed(1), "室外温度", "", "℃") +
        fig(vent.rhOut.toFixed(0), "室外湿度", "", "%") +
        fig(vent.dpOut.toFixed(1), "室外露点", "", "℃") +
        fig(n.online ? vent.delta.toFixed(1) : "—", "室内−室外含湿量", ventCls,
          n.online ? "g/m³" : "") +
        fig(vent.title, "通风适宜性", ventCls) +
      "</div>" +
      '<div class="vent-reason ' + vent.level + '">' + esc(vent.reason) + "</div>" +
      (n.online && vst
        ? ventBandSvg(n) +
          '<div class="vent-stats">过去 24 小时：适宜 ' + (vst.counts.ok / 60).toFixed(1) +
            " 小时 · 谨慎 " + (vst.counts.warn / 60).toFixed(1) +
            " 小时 · 不宜 " + (vst.counts.bad / 60).toFixed(1) + " 小时" +
            (vst.best
              ? "；最长连续适宜窗口 " + hm(n.series.ts[vst.best.from]) + "–" +
                hm(n.series.ts[vst.best.to]) + "（" + (vst.bestLen / 60).toFixed(1) + " 小时）"
              : "") +
            "。</div>"
        : '<div class="note">' + (n.online ? "" : "设备离线，当前室内读数不作为通风依据。") + "</div>") +
      '<div class="note" style="margin-top:10px">判定看的是绝对含湿量（g/m³），不是相对湿度：' +
        "室外 RH 高但温度低时，含湿量可能仍低于库内，通风反而能带走水汽；反过来，室外 RH 不高但温度高，也可能越通越湿。" +
        "室外温湿度为演示示意；实机需要外接室外温湿度传感器和防雨罩。当前只给判定，不会自动改写风机策略。</div>" +

      sec("05", "事件", "该节点近 24 小时") +
      '<table class="ledger"><thead><tr>' +
        '<th style="width:96px">时间</th><th style="width:88px">级别</th>' +
        '<th class="num" style="width:60px">峰值分</th><th class="num" style="width:62px">持续</th>' +
        "<th>自动处置</th><th style=\"width:66px\">结局</th>" +
        '<th style="width:140px">现场打标</th><th style="width:56px"></th>' +
      "</tr></thead><tbody>" +
        (evRows || '<tr><td class="empty" colspan="8">该节点近 24 小时没有状态迁移</td></tr>') +
      "</tbody></table>" +

      sec("06", "事件回放", "拖滑块查看任意时刻；或点事件表里的「回放」") +
      '<div class="replay">' +
        '<div class="replay-ctrl">' +
          '<button class="btn sm" id="replayToggle">播放</button>' +
          '<input type="range" id="replayRange" min="0" max="' + (n.series.ts.length - 1) +
            '" value="' + (n.series.ts.length - 1) + '">' +
          '<span class="t" id="replayTime">' + fmtTime(n.series.ts[n.series.ts.length - 1]) + "</span>" +
        "</div>" +
        '<div class="replay-read" id="replayRead">' +
          replayReadout(n, n.series.ts.length - 1) + "</div>" +
      "</div>" +

      sec("07", "现场确认与播报", "现场看过了，再给模型一个标签") +
      '<div class="field-panel">' +
        (fld
          ? '<div class="field-head"><span class="stamp">现场已确认</span>' +
              '<span class="field-meta">' + esc(fld.by) + " · " + fmtTime(fld.at) + " · " +
                esc(FIELD_RESULT[fld.result] || fld.result) + "</span></div>" +
              (fld.note ? '<div class="field-note">' + esc(fld.note) + "</div>" : "")
          : '<div class="field-head"><span class="stamp pending">尚未现场确认</span>' +
              '<span class="field-meta">现场核实后点一下，写进本机并带到状态牌。</span></div>') +
        '<div class="field-actions">' +
          '<button class="btn" data-field-open>现场确认</button>' +
          '<button class="btn ghost" data-act="voice">语音播报</button>' +
          '<a class="btn ghost" href="#plate/' + n.id + '">现场状态牌</a>' +
        "</div>" +
        '<div class="note" style="margin-top:12px">现场确认会记下确认人、时间、结果和备注；勾选后，该仓尚未闭环的事件会按现场结果打标，' +
          "这样告警台账、对照分析和导出的 CSV 用的是同一份人工判断。</div>" +
      "</div>" +

      sec("08", "设备信息与操作", "") +
      '<div class="two-col">' +
        '<div class="kv">' +
          '<div class="row"><span class="k">节点编号</span><span class="v">' + n.id + "</span></div>" +
          '<div class="row"><span class="k">报文序号</span><span class="v">' + n.seq + "</span></div>" +
          '<div class="row"><span class="k">继电器</span><span class="v">0x' + n.relay.toString(16).padStart(2, "0") + "</span></div>" +
          '<div class="row"><span class="k">容量</span><span class="v">' + esc(n.capacity) + "</span></div>" +
          '<div class="row"><span class="k">tVOC 补偿后</span><span class="v">' + Math.round(n.latest.tvoc) + " ppb</span></div>" +
          '<div class="row"><span class="k">tVOC 未补偿</span><span class="v">' + Math.round(n.latest.tvocRaw) + " ppb</span></div>" +
          '<div class="row"><span class="k">CO₂ 等效</span><span class="v">' + Math.round(n.latest.co2) + " ppm</span></div>" +
          '<div class="row"><span class="k">同类基线</span><span class="v" style="color:' +
            (verdict.ok ? "var(--leaf)" : "var(--tomato)") + '">' +
            (verdict.ok ? "一致" : "偏高") + "</span></div>" +
          '<div class="row"><span class="k">最后上报</span><span class="v">' + fmtTime(n.lastReportTs) + "</span></div>" +
        "</div>" +
        "<div>" +
          '<div class="toolbar" style="margin-bottom:14px">' +
            '<button class="btn" data-act="fan">手动通风 2 分钟</button>' +
            '<button class="btn" data-act="dehum">手动除湿 2 分钟</button>' +
          "</div>" +
          '<div class="toolbar" style="margin-bottom:14px">' +
            '<button class="btn ghost" data-act="calib">重新标定基线</button>' +
            '<button class="btn ghost" data-act="csv">导出该节点 24 小时数据</button>' +
          "</div>" +
          '<div class="note" style="margin-bottom:10px">同类基线：' + esc(verdict.text) + "。</div>" +
          '<div class="note">手动操作在设备侧 2 分钟后自动交回自动策略。重新标定会丢弃已有基线，' +
          "设备需要约 2 小时重新学习这间库房的本底值。</div>" +
        "</div>" +
      "</div>" + foot();
  }

  // ---------------------------------------------------------------- 现场状态牌
  function plateAdvice(n, fld) {
    var lv = nodeLevel(n);
    var base = lv === "alert" ? "立即持续通风 + 除湿，检查堆垛内部温度，必要时翻倒或挑拣。"
      : lv === "critical" ? "开启间歇通风（开 5 分 / 停 5 分），尽快安排现场确认。"
      : lv === "offline" ? "检查供电与网络，恢复上报后再做判定。"
      : "当前状态正常，保持日常巡查。";
    if (fld) base += " 现场已确认：" + (FIELD_RESULT[fld.result] || fld.result) +
      (fld.note ? "（" + fld.note + "）" : "") + "。";
    return base;
  }

  function renderPlate() {
    var n = state.nodes.filter(function (x) { return x.id === state.nodeId; })[0];
    if (!n) {
      return '<div class="lede"><h1>未找到节点</h1></div>' +
        '<a class="back" href="#nodes">← 返回节点台账</a>';
    }
    var lv = nodeLevel(n);
    var L = LEVEL[lv] || lv;
    var col = STATE_HEX[lv] || STATE_HEX.normal;
    var fld = fieldOf(n);
    var vent = ventFor(n);
    var evs = state.alarms.filter(function (a) { return a.nodeId === n.id; });
    var lc = { confirmed: 0, wrong: 0, unsure: 0 };
    evs.forEach(function (a) {
      var l = state.labels[a.id];
      if (l && l.v === "true") lc.confirmed++;
      if (l && l.v === "false") lc.wrong++;
      if (l && l.v === "unsure") lc.unsure++;
    });
    return '<div class="plate-toolbar">' +
        '<a class="back" href="#node/' + n.id + '">← 返回节点</a>' +
        '<span class="grow"></span>' +
        '<button class="btn" data-field-open>现场确认</button>' +
        '<button class="btn ghost" data-act="voice">语音播报</button>' +
        '<button class="btn ghost" id="btnPrintPlate">打印状态牌</button>' +
      "</div>" +
      '<section class="plate" style="--plate-color:' + col + '">' +
        '<div class="plate-head">' +
          '<div class="plate-brand"><img src="assets/icon.svg" width="34" height="34" alt="">' +
            "<div><b>驿盾 · 现场状态牌</b><span>YIDUN FIELD STATUS</span></div></div>" +
          '<div class="plate-meta">' + n.id + "<br>" + fmtTime(Date.now()) + "</div>" +
        "</div>" +
        '<div class="plate-status">' +
          '<div class="plate-state" style="color:' + col + '">' + esc(L) + "</div>" +
          '<div class="plate-score"><b>' + (n.online ? n.latest.score.toFixed(2) : "—") +
            "</b><span>当前风险分</span></div>" +
        "</div>" +
        '<div class="plate-title">' + esc(n.name) + "</div>" +
        '<div class="plate-sub">' + esc(n.village) + " · " + esc(n.goods) + " · " +
          esc(n.form) + " · " + esc(n.capacity) + "</div>" +
        '<div class="plate-grid">' +
          '<div><span>温度</span><b>' + (n.online ? n.latest.temp.toFixed(1) + "℃" : "—") + "</b></div>" +
          '<div><span>相对湿度</span><b>' + (n.online ? n.latest.rh.toFixed(0) + "%" : "—") + "</b></div>" +
          '<div><span>tVOC（补偿后）</span><b>' + (n.online ? Math.round(n.latest.tvoc) + " ppb" : "—") + "</b></div>" +
          '<div><span>同类基线</span><b>' + Math.round(n.baseline) + " ppb</b></div>" +
          '<div><span>室外温湿度</span><b>' + vent.tOut.toFixed(1) + "℃ / " + vent.rhOut.toFixed(0) + "%</b></div>" +
          '<div><span>通风条件</span><b class="pv-' + vent.level + '">' + vent.title + "</b></div>" +
        "</div>" +
        '<div class="plate-suggest"><b>处置建议</b><span>' + esc(plateAdvice(n, fld)) + "</span></div>" +
        '<div class="plate-events">近 24 小时事件 ' + evs.length + " 条" +
          (evs.length ? "（确认 " + lc.confirmed + " / 误报 " + lc.wrong + " / 待查 " + lc.unsure + "）" : "") +
          "　·　本牌数据为演示数据，不代表真实粮情。</div>" +
        (fld
          ? '<div class="plate-field confirmed">' +
              '<div class="plate-stamp">现场已确认</div>' +
              '<div class="plate-field-meta">' + esc(fld.by) + " · " + fmtTime(fld.at) + " · " +
                esc(FIELD_RESULT[fld.result] || fld.result) + "</div>" +
              (fld.note ? '<div class="plate-field-note">' + esc(fld.note) + "</div>" : "") +
            "</div>"
          : '<div class="plate-field">' +
              '<div class="plate-field-title">现场确认</div>' +
              '<div class="plate-sign">确认人：________________　　时间：________________</div>' +
              '<div class="plate-sign">现场结果：□ 确认异常　□ 误报　□ 已处置　□ 仅巡查</div>' +
              '<div class="plate-sign">备注：____________________________________________</div>' +
            "</div>") +
        '<div class="plate-foot">数据时间 ' + fmtTime(n.lastReportTs) +
          " · 由驿盾上位机生成 · 离线运行 · 数据不出本地</div>" +
      "</section>";
  }

  // ---------------------------------------------------------------- 语音与现场确认
  function announceText(n) {
    var lv = nodeLevel(n);
    if (!n.online) {
      return "驿盾播报。" + n.name + "，设备离线，请检查供电和网络。";
    }
    var head = "驿盾播报。" + n.name + "，当前状态：" + (LEVEL[lv] || lv) +
      "，风险分 " + n.latest.score.toFixed(2) + "。";
    if (lv === "normal") {
      return head + "温度 " + n.latest.temp.toFixed(1) + " 摄氏度，相对湿度 " +
        n.latest.rh.toFixed(0) + "%。请保持日常巡查。";
    }
    var action = lv === "alert" ? "请立即持续通风并除湿，尽快到现场确认。"
      : "请开启间歇通风，并安排现场确认。";
    var fld = fieldOf(n);
    return head + "温度 " + n.latest.temp.toFixed(1) + " 摄氏度，相对湿度 " +
      n.latest.rh.toFixed(0) + "%。" + action + (fld ? "该仓已现场确认。" : "");
  }

  function speakNode(n) {
    var txt = announceText(n);
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      toast("当前浏览器不支持语音播报：" + txt);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(txt);
      u.lang = "zh-CN";
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
      toast("正在播报该节点（使用系统语音，离线可用性取决于本机语音包）");
    } catch (e) {
      toast("语音初始化失败：" + txt);
    }
  }

  function openFieldModal(nodeId) {
    var n = state.nodes.filter(function (x) { return x.id === nodeId; })[0];
    if (!n) return;
    var f = fieldOf(n);
    var openCount = state.alarms.filter(function (a) {
      return a.nodeId === n.id && a.outcome === "open";
    }).length;
    state.fieldNodeId = n.id;
    $("fieldTitle").textContent = "现场确认 · " + n.name;
    $("fieldBy").value = (f && f.by) || loadChoice("yidun.operator", "村管员");
    $("fieldResult").value = f ? f.result : "confirm";
    $("fieldNote").value = f ? (f.note || "") : "";
    $("fieldLabel").checked = openCount > 0;
    $("fieldHint").textContent = openCount > 0
      ? "该仓有 " + openCount + " 条尚未闭环的事件。勾选后，这些事件的标签会按现场结果更新。"
      : "该仓目前没有未闭环事件；确认信息仍会带到状态牌上。";
    var m = $("fieldModal");
    m.classList.add("show");
    m.setAttribute("aria-hidden", "false");
  }

  function closeFieldModal() {
    var m = $("fieldModal");
    if (!m) return;
    m.classList.remove("show");
    m.setAttribute("aria-hidden", "true");
    state.fieldNodeId = null;
  }

  function saveFieldConfirm() {
    var n = state.nodes.filter(function (x) { return x.id === state.fieldNodeId; })[0];
    if (!n) return;
    var by = ($("fieldBy").value || "").trim() || "村管员";
    var result = $("fieldResult").value;
    var note = ($("fieldNote").value || "").trim();
    var at = Date.now();
    state.field[n.id] = { at: at, by: by, result: result, note: note };
    saveField();
    saveChoice("yidun.operator", by);

    if ($("fieldLabel").checked && result !== "patrol") {
      var lv = result === "false" ? "false" : "true";
      state.alarms.forEach(function (a) {
        if (a.nodeId !== n.id || a.outcome !== "open") return;
        state.labels[a.id] = {
          v: lv, by: by, at: at,
          note: "现场确认：" + (FIELD_RESULT[result] || result) + (note ? "；" + note : "")
        };
      });
      saveLabels();
    }
    closeFieldModal();
    if (state.page === "node" || state.page === "plate" || state.page === "alarms" || state.page === "compare") {
      render();
    }
    toast("现场确认已保存：" + by + " · " + (FIELD_RESULT[result] || result));
  }

  function exportLabels() {
    var lines = [["编号", "节点", "时间", "级别", "结局", "标签", "标注人", "标注时间", "备注"].join(",")];
    state.alarms.forEach(function (a) {
      var l = state.labels[a.id] || {};
      var oc = OUTCOME[a.outcome] || OUTCOME.open;
      lines.push([
        a.id, a.nodeName, fmtTime(a.time), LEVEL[a.level] || "", oc.text,
        LABEL_TEXT[l.v] || "未标注", l.by || "",
        l.at ? fmtTime(l.at) : "", l.note || ""
      ].map(csvCell).join(","));
    });
    download("驿盾-现场标注-" + Date.now() + ".csv", lines.join("\n"));
    toast("已导出标注");
  }

  // ---------------------------------------------------------------- 图表
  function paint() {
    if (state.page === "nodes") {
      var c = $("ribbon");
      if (c) YidunChart.ribbon(c, { nodes: state.nodes, onPick: function (id) { location.hash = "node/" + id; } });
      return;
    }

    if (state.page === "compare") {
      var cc = $("chartCmp");
      if (cc) {
        var ca = state.nodes.filter(function (x) { return x.id === state.compareA; })[0] || state.nodes[0];
        var cb = state.nodes.filter(function (x) { return x.id === state.compareB; })[0] || state.nodes[1] || state.nodes[0];
        YidunChart.line(cc, {
          xs: ca.series.ts,
          height: 240,
          series: [
            { data: ca.series.score, color: "#4E8F5F", width: 1.8, legend: ca.id },
            { data: cb.series.score, color: "#5B93B8", width: 1.6, legend: cb.id }
          ],
          left: { label: "风险分", min: 0, max: 1 },
          showRight: false,
          guides: [
            { v: 0.65, axis: "left", color: "#E0933C", label: "临界 0.65" },
            { v: 0.85, axis: "left", color: "#D6553E", label: "报警 0.85" }
          ],
          yTicks: 4,
          xTicks: 6
        });
      }
      return;
    }

    if (state.page === "weekly") {
      var cw = $("chartWeek");
      if (cw) {
        var xsW = state.nodes[0].weekly.ts;
        var on = state.nodes.filter(function (n) { return n.online; });
        var dataW = xsW.map(function (_, i) {
          var sum = 0;
          for (var j = 0; j < on.length; j++) sum += on[j].weekly.score[i];
          return sum / Math.max(on.length, 1);
        });
        YidunChart.line(cw, {
          xs: xsW,
          height: 220,
          dateLabels: true,
          series: [{ data: dataW, color: "#4E8F5F", width: 1.8, legend: "平均风险分" }],
          left: { min: 0, max: 1 },
          showRight: false,
          guides: [
            { v: 0.65, axis: "left", color: "#E0933C", label: "临界 0.65" },
            { v: 0.85, axis: "left", color: "#D6553E", label: "报警 0.85" }
          ],
          yTicks: 4,
          xTicks: 6
        });
      }
      return;
    }

    if (state.page !== "node") return;
    var n = state.nodes.filter(function (x) { return x.id === state.nodeId; })[0];
    if (!n) return;

    var xs = n.series.ts;

    var c1 = $("chartVoc");
    if (c1) {
      YidunChart.line(c1, {
        xs: xs,
        height: 250,
        series: [
          { data: n.series.tvocRaw, color: "#E0933C", width: 1.1, dash: [5, 4], legend: "未补偿" },
          { data: n.series.tvoc, color: "#4E8F5F", width: 1.8, legend: "补偿后" },
          { data: n.series.score, color: "#D6553E", width: 1.2, dash: [3, 3], axis: "right", legend: "风险分" }
        ],
        left: { label: "ppb" },
        right: { min: 0, max: 1 },
        bands: [
          { from: 0.65, to: 0.85, axis: "right", color: "rgba(224,147,60,.10)" },
          { from: 0.85, to: 1, axis: "right", color: "rgba(214,85,62,.10)" }
        ],
        guides: [
          { v: 0.65, axis: "right", color: "#E0933C", label: "临界 0.65" },
          { v: 0.85, axis: "right", color: "#D6553E", label: "报警 0.85" }
        ],
        annotations: annotationsFor(n),
        yTicks: 4,
        xTicks: 6
      });
    }

    var c2 = $("chartEnv");
    if (c2) {
      YidunChart.line(c2, {
        xs: xs,
        height: 250,
        series: [
          { data: n.series.temp, color: "#5B93B8", width: 1.5, legend: "温度" },
          { data: n.series.rh, color: "#7C5FA8", width: 1.3, dash: [4, 3], axis: "right", legend: "湿度" }
        ],
        right: { min: 0, max: 100 },
        yTicks: 4,
        xTicks: 4
      });
    }

    var c3 = $("chartPhase");
    if (c3) YidunChart.phase(c3, n, { height: 268 });
  }

  // ---------------------------------------------------------------- 渲染
  function render() {
    // 离开页面就停掉回放定时器，避免在别的页面上空转
    if (state.replayTimer) {
      clearInterval(state.replayTimer);
      state.replayTimer = null;
    }

    var html = {
      overview: renderOverview,
      nodes: renderNodes,
      alarms: renderAlarms,
      compare: renderCompare,
      weekly: renderWeekly,
      settings: renderSettings,
      about: renderAbout,
      node: renderNodeDetail,
      plate: renderPlate
    }[state.page]();

    var view = $("view");
    view.className = "page " + (state.page === "overview" ? "dashboard-page" : "inner-page");
    view.innerHTML = html;
    document.body.classList.toggle("dashboard-mode", state.page === "overview");
    bind();
    requestAnimationFrame(paint);
  }

  function updateTopbar() {
    var parent = state.page === "node" || state.page === "plate" ? "nodes" : state.page;
    document.querySelectorAll("#tabs a").forEach(function (a) {
      a.classList.toggle("active", a.dataset.page === parent);
    });

    var online = state.nodes.filter(function (n) { return n.online; }).length;
    $("onlineTag").textContent = online + "/" + state.nodes.length + " 在线";

    var mt = $("modeTag");
    if (state.live) {
      mt.className = "mode live";
      mt.innerHTML = "<i></i>实机 " + (state.devIp || "");
    } else {
      mt.className = "mode";
      mt.innerHTML = "<i></i>演示数据";
    }
  }

  // ---------------------------------------------------------------- 路由
  function route() {
    var h = decodeURIComponent((location.hash || "").replace(/^#/, ""));
    var page = "overview", nodeId = null;
    if (h.indexOf("node/") === 0) {
      page = "node";
      nodeId = h.slice(5);
    } else if (h.indexOf("plate/") === 0) {
      page = "plate";
      nodeId = h.slice(6);
    } else if (["overview", "nodes", "alarms", "compare", "weekly", "settings", "about"].indexOf(h) >= 0) {
      page = h;
    }
    state.page = page;
    state.nodeId = nodeId;
    updateTopbar();
    render();
  }

  // ---------------------------------------------------------------- 交互
  function bind() {
    document.querySelectorAll("[data-node]").forEach(function (tr) {
      tr.addEventListener("click", function () {
        location.hash = "node/" + tr.dataset.node;
      });
    });

    document.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (state.page === "nodes") state.nodeFilter = btn.dataset.filter;
        else state.alarmFilter = btn.dataset.filter;
        render();
      });
    });

    var en = $("btnExportNodes");
    if (en) en.addEventListener("click", exportNodes);

    var ea = $("btnExportAlarms");
    if (ea) ea.addEventListener("click", exportAlarms);

    document.querySelectorAll("[data-param]").forEach(function (inp) {
      inp.addEventListener("change", function () {
        var key = inp.dataset.param, scale = Number(inp.dataset.scale) || 1;
        var v = Number(inp.value);
        if (!isFinite(v)) { inp.value = state.params[key] / scale; return; }
        state.params[key] = Math.round(v * scale * 1e6) / 1e6;
        saveParams(state.params);
        // 手改过任何一项就不算套着模板了
        state.template = "";
        try { localStorage.removeItem("yidun.template.v1"); } catch (e) { /* ignore */ }
        updateTemplateUI();
      });
    });

    document.querySelectorAll("[data-template]").forEach(function (b) {
      b.addEventListener("click", function () { applyTemplate(b.dataset.template); });
    });

    var ew = $("btnExportWeekly");
    if (ew) ew.addEventListener("click", exportWeekly);

    var rs = $("btnResetParams");
    if (rs) rs.addEventListener("click", function () {
      saveParams(Object.assign({}, D.firmwareDefaults));
      render();
      toast("已恢复固件默认值");
    });

    var gen = $("btnGenHeader");
    if (gen) gen.addEventListener("click", function () {
      var p = state.params;
      var intKeys = ["RULE_RH_HIGH_PCT", "RULE_TAINT_T_C", "RULE_TAINT_RH_PCT",
        "REPORT_PERIOD_S", "CAL_SAMPLES", "FAN_MAX_CONTINUOUS_MS", "INEFFECTIVE_WINDOW_MS"];
      function f(k) {
        if (intKeys.indexOf(k) >= 0) return String(Math.round(p[k]));
        return p[k].toFixed(2) + "f";
      }
      var txt = [
        "// ---- 由驿盾上位机生成 ----",
        "// 品类模板：" + templateName() + (state.template ? "" : "（人工校准）"),
        "#define SCORE_ENTER_CRITICAL   " + f("SCORE_ENTER_CRITICAL"),
        "#define SCORE_ENTER_ALERT      " + f("SCORE_ENTER_ALERT"),
        "#define SCORE_EXIT_CRITICAL    " + f("SCORE_EXIT_CRITICAL"),
        "#define SCORE_EXIT_ALERT       " + f("SCORE_EXIT_ALERT"),
        "// 规则兜底：任何模型输出都不能覆盖这三条",
        "#define RULE_RH_HIGH_PCT       " + f("RULE_RH_HIGH_PCT"),
        "#define RULE_TAINT_T_C         " + f("RULE_TAINT_T_C"),
        "#define RULE_TAINT_RH_PCT      " + f("RULE_TAINT_RH_PCT"),
        "#define REPORT_PERIOD_S        " + f("REPORT_PERIOD_S"),
        "#define CAL_SAMPLES            " + f("CAL_SAMPLES"),
        "// 执行器保护",
        "#define FAN_MAX_CONTINUOUS_MS  " + f("FAN_MAX_CONTINUOUS_MS") + "UL",
        "#define INEFFECTIVE_WINDOW_MS  " + f("INEFFECTIVE_WINDOW_MS") + "UL"
      ].join("\n");
      var out = $("headerOut");
      out.value = txt;
      out.focus();
      out.select();
    });

    var cp = $("btnCopyHeader");
    if (cp) cp.addEventListener("click", function () {
      var out = $("headerOut");
      if (!out || !out.value) { toast("请先生成"); return; }
      if (navigator.clipboard) {
        navigator.clipboard.writeText(out.value).then(
          function () { toast("已复制到剪贴板"); },
          function () { out.select(); toast("已选中，按 Ctrl+C 复制"); }
        );
      } else {
        out.select(); toast("已选中，按 Ctrl+C 复制");
      }
    });

    var cb = $("btnConnect");
    if (cb) cb.addEventListener("click", connectDevice);

    document.querySelectorAll("[data-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.act;
        var n = state.nodes.filter(function (x) { return x.id === state.nodeId; })[0];
        if (act === "csv") {
          if (n) exportNode(n);
        } else if (act === "voice") {
          if (n) speakNode(n);
        } else if (act === "calib") {
          toast("已下发重标定指令（演示模式不会真的发送）");
        } else {
          toast("已下发手动指令，2 分钟后自动交回自动策略（演示模式）");
        }
      });
    });

    // ---- 一键现场打标 ----
    document.querySelectorAll("[data-label]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        var id = b.dataset.lkey, v = b.dataset.label;
        setLabel(id, v);
        document.querySelectorAll("[data-label]").forEach(function (bb) {
          if (bb.dataset.lkey !== id) return;
          bb.classList.toggle("active", bb.dataset.label === v);
        });
        if (state.page === "compare" || state.page === "alarms") render();
        toast("已标注：" + (LABEL_TEXT[v] || v));
      });
    });

    // ---- 现场确认 ----
    document.querySelectorAll("[data-field-open]").forEach(function (b) {
      b.addEventListener("click", function () { openFieldModal(state.nodeId); });
    });

    // ---- 对照选择 / 标注导出 / 打码打印 ----
    var cmpA = $("cmpA");
    if (cmpA) cmpA.addEventListener("change", function () {
      state.compareA = cmpA.value;
      saveChoice("yidun.compare.a", state.compareA);
      render();
    });
    var cmpB = $("cmpB");
    if (cmpB) cmpB.addEventListener("change", function () {
      state.compareB = cmpB.value;
      saveChoice("yidun.compare.b", state.compareB);
      render();
    });
    var eL = $("btnExportLabels");
    if (eL) eL.addEventListener("click", exportLabels);
    var bp = $("btnPrintPlate");
    if (bp) bp.addEventListener("click", function () { window.print(); });

    // ---- 事件回放控制 ----
    var replayRange = $("replayRange");
    if (replayRange) {
      var nodeN = state.nodes.filter(function (x) { return x.id === state.nodeId; })[0];
      if (nodeN) {
        var setIdx = function (rawIdx) {
          var idx = Math.max(0, Math.min(nodeN.series.ts.length - 1, Math.round(Number(rawIdx))));
          replayRange.value = idx;
          var cv = $("chartVoc");
          if (cv) cv._hoverIdx = idx;
          var tEl = $("replayTime");
          if (tEl) tEl.textContent = fmtTime(nodeN.series.ts[idx]);
          var rd = $("replayRead");
          if (rd) rd.innerHTML = replayReadout(nodeN, idx);
          paint();
        };
        replayRange.addEventListener("input", function () { setIdx(replayRange.value); });

        var rpBtn = $("replayToggle");
        if (rpBtn) rpBtn.addEventListener("click", function () {
          if (state.replayTimer) {
            clearInterval(state.replayTimer);
            state.replayTimer = null;
            rpBtn.textContent = "播放";
            return;
          }
          var cur = Number(replayRange.value);
          if (cur >= nodeN.series.ts.length - 1) cur = 0;
          rpBtn.textContent = "暂停";
          state.replayTimer = setInterval(function () {
            cur += 2;
            if (cur >= nodeN.series.ts.length - 1) {
              cur = nodeN.series.ts.length - 1;
              clearInterval(state.replayTimer);
              state.replayTimer = null;
              rpBtn.textContent = "播放";
            }
            setIdx(cur);
          }, 90);
        });

        document.querySelectorAll("[data-replay]").forEach(function (b) {
          b.addEventListener("click", function (e) {
            e.stopPropagation();
            setIdx(Number(b.dataset.replay));
          });
        });
      }
    }
  }

  // ---------------------------------------------------------------- 导出
  function download(name, text) {
    var blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  function csvCell(v) {
    var s = String(v == null ? "" : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportNodes() {
    var lines = [["编号", "名称", "所在村", "品类", "形式", "容量", "状态",
      "风险分", "温度", "湿度", "tVOC", "电池mV", "最后上报"].join(",")];
    state.nodes.forEach(function (n) {
      lines.push([
        n.id, n.name, n.village, n.goods, n.form, n.capacity, LEVEL[nodeLevel(n)] || "",
        n.online ? n.latest.score.toFixed(3) : "", n.online ? n.latest.temp : "",
        n.online ? n.latest.rh : "", n.online ? Math.round(n.latest.tvoc) : "",
        n.batteryMv, fmtTime(n.lastReportTs)
      ].join(","));
    });
    download("驿盾-节点清单-" + Date.now() + ".csv", lines.join("\n"));
    toast("已导出节点清单");
  }

  function exportAlarms() {
    var lines = [["编号", "时间", "节点", "级别", "峰值分", "温度", "湿度", "tVOC",
      "持续分钟", "处置", "结局"].join(",")];
    state.alarms.forEach(function (a) {
      lines.push([
        a.id, fmtTime(a.time), a.nodeName, LEVEL[a.level] || "", a.peakScore.toFixed(3),
        a.temp, a.rh, Math.round(a.tvoc), a.durationMin, a.action,
        (OUTCOME[a.outcome] || {}).text || ""
      ].join(","));
    });
    download("驿盾-告警台账-" + Date.now() + ".csv", lines.join("\n"));
    toast("已导出台账");
  }

  function exportNode(n) {
    var lines = [["时间", "温度", "湿度", "tVOC补偿后", "tVOC未补偿", "CO2等效", "风险分", "状态"].join(",")];
    for (var i = 0; i < n.series.ts.length; i++) {
      lines.push([
        fmtTime(n.series.ts[i]), n.series.temp[i], n.series.rh[i],
        n.series.tvoc[i], n.series.tvocRaw[i], n.series.co2[i],
        n.series.score[i].toFixed(3), LEVEL[n.series.state[i]] || ""
      ].join(","));
    }
    download(n.id + "-24小时数据.csv", lines.join("\n"));
    toast("已导出该节点数据");
  }

  // ---------------------------------------------------------------- 实机
  function connectDevice() {
    var ip = ($("devIp") || {}).value || "";
    var m = ip.trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (!m) { toast("请输入形如 192.168.4.1 的地址"); return; }

    state.devIp = m[1];
    clearInterval(state.liveTimer);
    var url = "http://" + m[1] + "/api/status";

    function tick() {
      fetch(url, { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (s) {
          state.live = s;
          state.liveAt = Date.now();
          updateTopbar();
          if (state.page === "overview") render();
        })
        .catch(function () {
          state.live = null;
          updateTopbar();
          if (state.page === "overview") render();
          toast("连接失败：请确认已连上节点热点，且地址正确");
          clearInterval(state.liveTimer);
        });
    }

    tick();
    state.liveTimer = setInterval(tick, 3000);
  }

  // ---------------------------------------------------------------- 启动
  function boot() {
    // 支持 ?node=YD-02 直接打开节点
    try {
      var q = new URLSearchParams(location.search).get("node");
      if (q) location.hash = "node/" + q;
    } catch (e) { /* ignore */ }

    window.addEventListener("hashchange", route);

    var fSave = $("fieldSave");
    if (fSave) fSave.addEventListener("click", saveFieldConfirm);
    var fCancel = $("fieldCancel");
    if (fCancel) fCancel.addEventListener("click", closeFieldModal);
    var fClose = $("fieldClose");
    if (fClose) fClose.addEventListener("click", closeFieldModal);
    var fModal = $("fieldModal");
    if (fModal) fModal.addEventListener("click", function (e) {
      if (e.target === fModal) closeFieldModal();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeFieldModal();
    });

    route();

    function tickClock() {
      var d = new Date();
      var c = $("clock");
      if (c) {
        c.textContent = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
          " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
      }
    }
    tickClock();
    setInterval(tickClock, 1000);

    var rt = null;
    window.addEventListener("resize", function () {
      clearTimeout(rt);
      rt = setTimeout(paint, 150);
    });
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
