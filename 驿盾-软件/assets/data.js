/* ==========================================================================
   驿盾 · 演示数据
   
   用途：在没有接实机的情况下，让上位机软件有完整、可信、可复现的数据。
   
   几条约束：
   1) 用固定种子的伪随机，保证每次打开软件看到的数据都一样。
      演示时如果数字每次乱跳，评委会怀疑你在放录像。
   2) 数值按真实量级取：稻谷仓 tVOC 本底 150~400 ppb，果蔬库偏高，
      温度日较差 4~6 ℃，湿度靠昼夜反向波动。
   3) 风险分用与固件一致的公式算，不是随便编一个数：
        z    = -3.2 + 0.9*log2(tvoc/base) + 1.1*slopeNorm + 1.0*rhExcess
        score= 1/(1+e^-z)
      这样软件上的曲线和固件里的判定逻辑是同一套。
   ========================================================================== */

(function (global) {
  "use strict";

  // ---------- 确定性随机 ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const sigmoid = z => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

  // ---------- 仓储单元 ----------
  // 每个节点给一组"物性参数"，让曲线看起来像不同的东西在呼吸
  const NODE_SEED = [
    {
      id: "YD-01", name: "王家坳一号仓", village: "王家坳村",
      goods: "稻谷", form: "散装仓", capacity: "12 t",
      baseTvoc: 210, baseCo2: 520, meanT: 19, meanRh: 62,
      fault: false, scenario: "quiet",
    },
    {
      id: "YD-02", name: "李家湾果蔬简易库", village: "李家湾村",
      goods: "柑橘", form: "简易冷库", capacity: "3.5 t",
      baseTvoc: 460, baseCo2: 640, meanT: 12, meanRh: 84,
      fault: false, scenario: "spoil",
    },
    {
      id: "YD-03", name: "后山村玉米穗储仓", village: "后山村",
      goods: "玉米穗", form: "穗储棚", capacity: "8 t",
      baseTvoc: 180, baseCo2: 470, meanT: 22, meanRh: 58,
      fault: false, scenario: "humidity",
    },
    {
      id: "YD-04", name: "镇产后服务中心 3 号库", village: "镇区",
      goods: "小麦", form: "房式仓", capacity: "40 t",
      baseTvoc: 240, baseCo2: 560, meanT: 17, meanRh: 55,
      fault: false, scenario: "quiet",
    },
    {
      id: "YD-05", name: "赵家坪薯窖", village: "赵家坪村",
      goods: "甘薯", form: "地下窖", capacity: "5 t",
      baseTvoc: 330, baseCo2: 780, meanT: 14, meanRh: 91,
      fault: false, scenario: "rising",
    },
    {
      id: "YD-06", name: "河湾村果品库", village: "河湾村",
      goods: "苹果", form: "通风库", capacity: "6 t",
      baseTvoc: 290, baseCo2: 600, meanT: 9, meanRh: 78,
      fault: true, scenario: "offline",
    },
    {
      // 同品类对照：和 YD-01 同为稻谷，但本底偏高（可能是进气口积尘、
      // 靠近包装/柴油存放点，或传感器漂移）。群体基线功能要用它演示。
      id: "YD-07", name: "王家坳二号仓", village: "王家坳村",
      goods: "稻谷", form: "散装仓", capacity: "10 t",
      baseTvoc: 640, baseCo2: 540, meanT: 20, meanRh: 60,
      fault: false, scenario: "quiet",
    },
    {
      // 同品类对照：和 YD-02 同为柑橘，本底正常，用来做"无异常"的一组
      id: "YD-08", name: "李家湾二号库", village: "李家湾村",
      goods: "柑橘", form: "简易冷库", capacity: "3 t",
      baseTvoc: 500, baseCo2: 660, meanT: 11, meanRh: 82,
      fault: false, scenario: "quiet",
    },
  ];

  const HOURS = 24;
  const STEP_MIN = 1;
  const POINTS = (HOURS * 60) / STEP_MIN;   // 1440

  // ---------- 生成单节点 24h 时序 ----------
  function genNode(cfg, idx) {
    const rnd = mulberry32(0x9e37 + idx * 7919);
    const ts = new Array(POINTS);
    const temp = new Array(POINTS);
    const rh = new Array(POINTS);
    const tvoc = new Array(POINTS);
    const tvocRaw = new Array(POINTS);
    const co2 = new Array(POINTS);
    const score = new Array(POINTS);

    // 腐败开始时刻（分钟，从序列起点算）
    let onset = Infinity;
    if (cfg.scenario === "spoil") onset = 60 * 17 + 10;      // 傍晚入库温度降不下来
    if (cfg.scenario === "rising") onset = 60 * 21;          // 深夜开始缓慢上升

    // 腐败强度：不同品类差别很大。柑橘在简易冷库里一旦失温，气体释放
    // 能到本底的十几倍；薯窖是慢性的，爬升慢但一直不回头。
    const prof = cfg.scenario === "spoil"
      ? { amp: 18, tau: 200, rhAmp: 10 }
      : { amp: 10, tau: 300, rhAmp: 10 };

    const now = Date.now();
    const startTs = now - HOURS * 3600 * 1000;
    let slopeEma = 0;

    for (let i = 0; i < POINTS; i++) {
      ts[i] = startTs + i * STEP_MIN * 60000;

      // 昼夜：一天的正弦，相位让最热在下午三点前后
      const dayPhase = ((i / 60 + 3) / 24) * Math.PI * 2;
      const diurnal = Math.sin(dayPhase);

      let t = cfg.meanT + 3.2 * diurnal + (rnd() - 0.5) * 0.35;
      // 湿度与温度反相：白天升温、湿度下降
      let h = cfg.meanRh - 6.5 * diurnal + (rnd() - 0.5) * 1.4;

      // 开门扰动：每天两三次，湿度短时下降、VOC 冲高
      let doorPulse = 0;
      const doorTimes = [7.5, 11.2, 15.5];
      for (const dt of doorTimes) {
        const m = i % 1440;
        const d = Math.abs(m - dt * 60);
        if (d < 12) doorPulse += Math.exp(-d / 5);
      }

      h -= doorPulse * 7;

      // 腐败进程
      let spoil = 0;
      if (Number.isFinite(onset) && i > onset) {
        const after = i - onset;
        spoil = prof.amp * (1 - Math.exp(-after / prof.tau));
        h += prof.rhAmp * (1 - Math.exp(-after / 140));
        t += 1.6 * (1 - Math.exp(-after / 240));   // 呼吸产热
      }

      const humId = clamp(h, 28, 99);
      const tv = cfg.baseTvoc * (1 + (rnd() - 0.5) * 0.05) + cfg.baseTvoc * spoil;
      const raw = tv * (1 + 0.42 * clamp((humId - 60) / 40, 0, 1)) + doorPulse * cfg.baseTvoc * 1.6;

      // CO2：呼吸作用，封闭时长越久越高
      const c2 = cfg.baseCo2 + spoil * 260 + doorPulse * 40 + (rnd() - 0.5) * 12;

      temp[i] = +t.toFixed(2);
      rh[i] = +humId.toFixed(1);
      tvoc[i] = +tv.toFixed(0);
      tvocRaw[i] = +raw.toFixed(0);
      co2[i] = +c2.toFixed(0);

      // ---- 与固件同构的风险分 ----
      const ratio = clamp(tv / cfg.baseTvoc, 0.05, 50);
      const lv = Math.log2(Math.max(ratio, 0.5));
      const rhExcess = clamp((humId - 70) / 30, 0, 1);
      // 斜率用最近 30 个点的差分近似，单位换算成"每小时相对变化"
      // 再做一次一阶平滑：不做的话，腐败恰好开始的那一帧斜率会瞬间拉满，
      // 风险分在图上变成一堵垂直的墙——真实系统里判定是有惯性的。
      let slopeNorm = 0;
      if (i >= 30) {
        const dv = (tv - tvoc[i - 30]) / 30;          // ppb/min
        slopeNorm = (dv / cfg.baseTvoc) * 60;
      }
      slopeNorm = clamp(slopeNorm, -8, 8);
      slopeEma = slopeEma * 0.9 + slopeNorm * 0.1;

      const z = -3.2 + 0.9 * lv + 1.1 * slopeEma + 1.0 * rhExcess;
      score[i] = +sigmoid(z).toFixed(4);
    }

    // 状态：带滞回，避免看点线抖动
    const state = new Array(POINTS);
    let cur = "normal";
    let up = 0, down = 0;
    for (let i = 0; i < POINTS; i++) {
      const s = score[i];
      if (cur === "normal") {
        up = s >= 0.65 ? up + 1 : 0;
        if (up >= 2) { cur = "critical"; up = 0; down = 0; }
      } else if (cur === "critical") {
        up = s >= 0.85 ? up + 1 : 0;
        down = s <= 0.4 ? down + 1 : 0;
        if (up >= 3) { cur = "alert"; up = 0; down = 0; }
        else if (down >= 3) { cur = "normal"; up = 0; down = 0; }
      } else {
        down = s <= 0.55 ? down + 1 : 0;
        if (down >= 3) { cur = "critical"; up = 0; down = 0; }
      }
      state[i] = cur;
    }

    const lastIdx = POINTS - 1;
    const online = !cfg.fault;
    const lastReportTs = online ? now - (idx % 3) * 9000 : now - 5 * 3600 * 1000;

    let batteryMv = 3840 + Math.round(rnd() * 240);
    if (cfg.id === "YD-05") batteryMv = 3412;       // 让它显示低电

    return {
      id: cfg.id,
      name: cfg.name,
      village: cfg.village,
      goods: cfg.goods,
      form: cfg.form,
      capacity: cfg.capacity,
      online,
      scenario: cfg.scenario,
      lastReportTs,
      baseline: cfg.baseTvoc,
      seq: 1200 + Math.round(rnd() * 500),
      batteryMv,
      relay: state[lastIdx] === "normal" ? 0 : (state[lastIdx] === "alert" ? 3 : 1),
      flags: 0,
      series: { ts, temp, rh, tvoc, tvocRaw, co2, score, state },
      latest: {
        temp: temp[lastIdx],
        rh: rh[lastIdx],
        tvoc: tvoc[lastIdx],
        tvocRaw: tvocRaw[lastIdx],
        co2: co2[lastIdx],
        score: score[lastIdx],
        state: state[lastIdx],
      },
    };
  }

  // ---------- 由时序反推告警记录 ----------
  // 一条告警 = 状态机保持在同一级别的连续区间。
  // 峰值分只在【本事件区间内】取最大，不能往后多看——否则会把"升级到报警"
  // 之后的高分算进"临界"事件里，两个事件都显示 1.00，看板上就没法区分了。
  function buildAlarms(nodes) {
    const out = [];
    let seq = 0;

    for (const n of nodes) {
      const st = n.series.state;
      const sc = n.series.score;
      const ts = n.series.ts;

      let start = 0;
      for (let i = 1; i <= st.length; i++) {
        const changed = i === st.length || st[i] !== st[start];
        if (!changed) continue;

        const level = st[start];
        if (level === "critical" || level === "alert") {
          const end = i - 1;

          let peak = 0;
          for (let k = start; k <= end; k++) if (sc[k] > peak) peak = sc[k];

          const next = i < st.length ? st[i] : null;
          // 结局：升级 / 回落 / 直到序列结束仍未闭环
          const outcome = next === null
            ? "open"
            : next === "alert" ? "escalated"
            : next === "normal" ? "recovered"
            : "changed";

          out.push({
            id: "AL" + String(++seq).padStart(4, "0"),
            nodeId: n.id,
            nodeName: n.name,
            time: ts[start],
            level,
            peakScore: peak,
            temp: n.series.temp[start],
            rh: n.series.rh[start],
            tvoc: n.series.tvoc[start],
            durationMin: Math.max(1, Math.round((ts[end] - ts[start]) / 60000)),
            // 干预动作按固件里的策略如实描述，不吹
            action: level === "alert"
              ? "持续通风 + 除湿"
              : "间歇通风（开 5 分 / 停 5 分）",
            outcome,
          });
        }
        start = i;
      }
    }

    out.sort((a, b) => b.time - a.time);
    return out;
  }

  // ---------- 按小时聚合的 7 天数据（周报用）----------
  // 真实设备上这应该是"每小时均值"的压缩存档；这里用同构模型生成 168 个点，
  // 时间尺度比 24h 序列粗，所以斜率与状态迁移都会更平缓。
  function genWeekly(cfg, idx) {
    const rnd = mulberry32(0x1f3a + idx * 4099);
    const N = 168;
    const now = Date.now();
    const startTs = now - N * 3600 * 1000;
    const ts = new Array(N), temp = new Array(N), rh = new Array(N);
    const tvoc = new Array(N), score = new Array(N);

    let onset = Infinity;
    if (cfg.scenario === "spoil") onset = 24 * 3 + 18;   // 第 4 天傍晚
    if (cfg.scenario === "rising") onset = 24 * 5 + 12;  // 第 6 天中午
    const prof = cfg.scenario === "spoil"
      ? { amp: 14, tau: 12 }
      : { amp: 8, tau: 18 };

    let slopeEma = 0;
    for (let i = 0; i < N; i++) {
      ts[i] = startTs + i * 3600000;
      const dayPhase = ((i % 24) / 24) * Math.PI * 2;
      let t = cfg.meanT + 3.2 * Math.sin(dayPhase) + (rnd() - 0.5) * 0.8;
      let h = cfg.meanRh - 6 * Math.sin(dayPhase) + (rnd() - 0.5) * 2;

      let spoil = 0;
      if (Number.isFinite(onset) && i > onset) {
        const after = i - onset;
        spoil = prof.amp * (1 - Math.exp(-after / prof.tau));
        h += 8 * (1 - Math.exp(-after / 20));
        t += 1.5 * (1 - Math.exp(-after / 30));
      }

      const humId = clamp(h, 28, 99);
      const tv = cfg.baseTvoc * (1 + (rnd() - 0.5) * 0.08) + cfg.baseTvoc * spoil;
      temp[i] = +t.toFixed(1);
      rh[i] = +humId.toFixed(0);
      tvoc[i] = +tv.toFixed(0);

      const lv = Math.log2(Math.max(clamp(tv / cfg.baseTvoc, 0.05, 50), 0.5));
      const rhExcess = clamp((humId - 70) / 30, 0, 1);
      let slopeNorm = 0;
      if (i >= 6) slopeNorm = ((tv - tvoc[i - 6]) / 6) / cfg.baseTvoc * 60;
      slopeNorm = clamp(slopeNorm, -8, 8);
      slopeEma = slopeEma * 0.75 + slopeNorm * 0.25;

      const z = -3.2 + 0.9 * lv + 1.1 * slopeEma + 1.0 * rhExcess;
      score[i] = +sigmoid(z).toFixed(4);
    }

    const state = new Array(N);
    let cur = "normal", up = 0, down = 0;
    for (let i = 0; i < N; i++) {
      const s = score[i];
      if (cur === "normal") {
        up = s >= 0.65 ? up + 1 : 0;
        if (up >= 2) { cur = "critical"; up = 0; down = 0; }
      } else if (cur === "critical") {
        up = s >= 0.85 ? up + 1 : 0;
        down = s <= 0.4 ? down + 1 : 0;
        if (up >= 3) { cur = "alert"; up = 0; down = 0; }
        else if (down >= 3) { cur = "normal"; up = 0; down = 0; }
      } else {
        down = s <= 0.55 ? down + 1 : 0;
        if (down >= 3) { cur = "critical"; up = 0; down = 0; }
      }
      state[i] = cur;
    }

    return { ts, temp, rh, tvoc, score, state };
  }

  // ---------- 片区室外气象（示意）----------
  // 实机上应由网关外接的室外温湿度传感器提供；演示数据与室内序列同尺度，
  // 用来算"室外空气能不能把库里的湿气带出去"，不做天气预报。
  function genOutdoor() {
    var rnd = mulberry32(0x5a17);
    var ts = new Array(POINTS), temp = new Array(POINTS), rh = new Array(POINTS);
    var now = Date.now();
    var startTs = now - HOURS * 3600 * 1000;
    for (var i = 0; i < POINTS; i++) {
      ts[i] = startTs + i * STEP_MIN * 60000;
      // 与室内数据同相位，白天热、夜里凉；室外昼夜温差比仓内大
      var dayPhase = ((i / 60 + 3) / 24) * Math.PI * 2;
      var diurnal = Math.sin(dayPhase);
      var t = 16.5 + 6.0 * diurnal + (rnd() - 0.5) * 0.7;
      var h = 68 - 10 * diurnal + (rnd() - 0.5) * 2.5;
      temp[i] = +t.toFixed(1);
      rh[i] = +clamp(h, 28, 97).toFixed(0);
    }
    return { ts: ts, temp: temp, rh: rh };
  }

  // ---------- 汇总 ----------
  function buildNodes() {
    return NODE_SEED.map((cfg, i) => {
      const n = genNode(cfg, i);
      n.weekly = genWeekly(cfg, i);
      return n;
    });
  }

  const nodes = buildNodes();
  const alarms = buildAlarms(nodes);
  const outdoor = genOutdoor();

  // ---------- 演示预置标注 ----------
  // 只用于演示"对照与打标"页面有东西可看：模拟村管员已经确认过两条、
  // 另一条还在查。实机不预置，全部由现场确认写入。点按钮可以覆盖。
  const demoLabels = {};
  alarms.forEach(function (a) {
    if (a.nodeId === "YD-02") {
      demoLabels[a.id] = { v: "true", by: "演示预置", at: a.time,
        note: "现场开袋有霉味、果皮软腐" };
    } else if (a.nodeId === "YD-05") {
      demoLabels[a.id] = { v: "unsure", by: "演示预置", at: a.time,
        note: "薯窖深处还没扒开看，待查" };
    }
  });

  // ---------- 对外 ----------
  global.YIDUN_DEMO = {
    version: "0.15.0",
    generatedAt: Date.now(),
    sampleIntervalS: 60,
    nodes,
    alarms,
    outdoor,
    demoLabels,
    // 供参数页展示的"固件侧默认值"，与 include/config.h 保持一致
    firmwareDefaults: {
      SCORE_ENTER_CRITICAL: 0.65,
      SCORE_ENTER_ALERT: 0.85,
      SCORE_EXIT_CRITICAL: 0.40,
      SCORE_EXIT_ALERT: 0.55,
      RULE_RH_HIGH_PCT: 88,
      RULE_TAINT_T_C: 35,
      RULE_TAINT_RH_PCT: 80,
      REPORT_PERIOD_S: 60,
      CAL_SAMPLES: 120,
      FAN_MAX_CONTINUOUS_MS: 2700000,
      INEFFECTIVE_WINDOW_MS: 7200000,
    },
  };
})(window);
