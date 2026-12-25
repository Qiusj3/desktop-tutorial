// =============================================================================
//  驿盾 YIDUN — 主程序
//
//  一个固件，两种角色：
//    节点（YIDUN_ROLE=1）：采样 → 判定 → 直接驱动执行器 → 上报
//    网关（YIDUN_ROLE=2）：接收上报 → 落盘 → 本地看板 → 可选短信
//
//  关键设计原则（也是答辩时的三条主线）：
//
//   ① 节点是自洽的。判定与执行完全不依赖网关、不依赖网络。
//      演示时把网关电源拔掉，节点照样通风、照样报警。
//   ② 时间轴是"窗口式"的。每 60 s 打开 30 s 窗口采一轮，其余时间休息。
//      这不是为了省电硬凑，而是因为 SGP30 需要 1 Hz 连续采样，
//      窗口式采样是「贴合器件规范」与「贴合太阳能供电」的交点。
//   ③ 所有决定都留痕。每次判定写本地 Flash，时间戳连续、断电不丢。
// =============================================================================
#include <Arduino.h>
#include <WiFi.h>
#include <Wire.h>

#include "actuator.h"
#include "alert.h"
#include "cellular.h"
#include "config.h"
#include "door_switch.h"
#include "envmath.h"
#include "espnow_link.h"
#include "fan_current.h"
#include "grain_temp.h"
#include "history.h"
#include "local_web.h"
#include "logstore.h"
#include "power.h"
#include "risk_engine.h"
#include "scd41.h"
#include "sgp30.h"
#include "sht41.h"
#include "yidun_types.h"

#if defined(YIDUN_DUTY_CYCLE)
#include <driver/gpio.h>
#include <esp_sleep.h>
#define YIDUN_NODE_WEB 0
// 电池工况：醒来采 30 s，睡到下一个周期
#define YIDUN_BUCKET_MS ACTIVE_WINDOW_MS
#else
#define YIDUN_NODE_WEB 1
// 常供电工况：整轮连续采样。这符合 SGP30「1 Hz 连续测量」的器件要求，
// 也比"采 30 秒休息 30 秒"能得到更稳的基线。
#define YIDUN_BUCKET_MS ((uint32_t)REPORT_PERIOD_S * 1000UL)
#endif

// ---------------------------------------------------------------------------
//  全局对象
// ---------------------------------------------------------------------------
static TwoWire          gBus(0);
static Sht41            gSht;
static Sgp30            gSgp;
static Scd41            gScd;
static Power            gPower;
static RiskEngine       gRisk;
static Actuator         gActuator;
static AlertIndicator   gAlert;
static EspNowLink       gLink;
static HistoryRing      gHistory;
static LogStore         gLog;
static LocalWeb         gWeb;
static Cellular         gCell;
static DoorSwitch       gDoor;
static FanCurrent       gFanCurrent;
static GrainTemp        gGrain;

// 断电/深睡后仍要保留的少量状态
RTC_DATA_ATTR static uint16_t gSeq = 0;
RTC_DATA_ATTR static uint8_t  gLastState = RISK_NORMAL;

static YidunPacket   gLastPkt;
static bool          gHavePkt        = false;
static uint32_t      gLastCycleMs    = 0;
static bool          gMuted          = false;
static bool          gSensorFault    = false;
static uint16_t      gSensorFaultCnt = 0;
static uint32_t      gBootWarmUntil  = 0;   // SGP30 上电预热结束时刻
static uint32_t      gLastFanSampleMs = 0;

// 网关侧多节点表：一个网关管一片库房（最多 32 个节点）。
// 没有这张表，多仓部署时会互相覆盖——这是"单节点演示"和"合作社部署"
// 最本质的区别，也是评审最容易追问的地方。
struct NodeSlot {
  bool        used   = false;
  YidunPacket pkt{};
  uint32_t    lastMs = 0;
};
static NodeSlot gNodes[33];  // 下标即 nodeId，0 号不用

// 采样窗口内的累加器
struct WindowAcc {
  bool     open      = false;
  uint32_t startMs   = 0;
  uint32_t lastSgpMs = 0;
  uint32_t lastShtMs = 0;
  uint32_t lastScdMs = 0;
  uint32_t sgpCount  = 0;
  double   tvocSum   = 0;
  double   co2eqSum  = 0;
  float    tC        = NAN;
  float    rhPct     = NAN;
  float    ahGm3     = NAN;
  float    co2Ndir   = 0.0f;
  bool     co2Valid  = false;
  float    tvocRawSnapshot = 0.0f;
  bool     gotRawSnapshot  = false;
};
static WindowAcc gWin;

// ---------------------------------------------------------------------------
//  工具
// ---------------------------------------------------------------------------
static void fillDefaults(YidunPacket& p) {
  memset(&p, 0, sizeof(p));
  p.magic   = YIDUN_MAGIC;
  p.version = YIDUN_PROTO_VER;
  p.nodeId  = (uint8_t)YIDUN_NODE_ID;
}

static const char* roleName() {
#if YIDUN_ROLE == YIDUN_ROLE_NODE
  return "node";
#else
  return "gateway";
#endif
}

// ---------------------------------------------------------------------------
//  传感器初始化（带重试——乡村现场最常见的问题是插头没插到底）
// ---------------------------------------------------------------------------
static void initSensors() {
  gBus.begin(PIN_I2C_SDA, PIN_I2C_SCL, PIN_I2C_HZ);
  delay(80);

  for (int attempt = 0; attempt < 3; ++attempt) {
    if (gSht.begin(gBus)) break;
    delay(200);
  }
  DBG("sht41: %s", gSht.present() ? "ok" : "FAIL");

  for (int attempt = 0; attempt < 3; ++attempt) {
    if (gSgp.begin(gBus)) break;
    delay(300);
  }
  DBG("sgp30: %s", gSgp.ok() ? "ok" : "FAIL");
  if (gSgp.ok()) {
    gSgp.initAirQuality();
    gSgp.measure();  // 触发第一次转换
  }

#ifdef YIDUN_HAS_SCD41
  gScd.begin(gBus);
  DBG("scd41: %s", gScd.present() ? "ok" : "absent");
#endif
}

// ---------------------------------------------------------------------------
//  一轮采样窗口
// ---------------------------------------------------------------------------
static void openWindow(uint32_t now) {
  gWin = WindowAcc{};
  // 注意：WindowAcc{} 是零初始化，会把结构体里的 NAN 默认值抹成 0。
  // 这里显式重置，保证 isnan() 判断"本轮还没读到"依然成立。
  gWin.tC    = NAN;
  gWin.rhPct = NAN;
  gWin.ahGm3 = NAN;
  gWin.open    = true;
  gWin.startMs = now;
  gWin.lastSgpMs = now;
  gWin.lastShtMs = 0;
  gWin.lastScdMs = 0;
}

static void serviceWindow(uint32_t now) {
  if (!gWin.open) return;

  // --- 温湿度：5 s 一次 ---
  if (now - gWin.lastShtMs >= SHT41_PERIOD_MS) {
    gWin.lastShtMs = now;
    float t = 0, rh = 0;
    if (gSht.read(t, rh)) {
      gWin.tC    = t;
      gWin.rhPct = rh;
      gWin.ahGm3 = yidunAbsHumidityGm3(t, rh);

      // 用实测绝对湿度做 SGP30 片上补偿——这是"多传感融合"真正的落点
      if (gSgp.ok()) gSgp.setAbsoluteHumidity(gWin.ahGm3);
    } else {
      ++gSensorFaultCnt;
    }
  }

  // --- SGP30：1 Hz，且跳过开机预热 ---
  if (now - gWin.lastSgpMs >= SGP30_PERIOD_MS) {
    gWin.lastSgpMs = now;
    // 预热只在【开机】时等一次。器件一直供电，桶与桶之间不需要重新预热——
    // 早期版本按"每个窗口预热 15 s"写，那样每轮都扔掉一半数据，是错的。
    if (gSgp.ok() && (int32_t)(now - gBootWarmUntil) >= 0) {
      if (gSgp.measure()) {
        gWin.tvocSum  += gSgp.tvoc();
        gWin.co2eqSum += gSgp.co2eq();
        ++gWin.sgpCount;
      } else {
        ++gSensorFaultCnt;
      }
    }
  }

  // --- SCD41：5 s 一次（若启用）---
#ifdef YIDUN_HAS_SCD41
  if (now - gWin.lastScdMs >= SCD41_PERIOD_MS) {
    gWin.lastScdMs = now;
    float c = 0, t = 0, rh = 0;
    if (gScd.read(c, t, rh)) {
      gWin.co2Ndir  = c;
      gWin.co2Valid = true;
      // NDIR 的温湿度比 SHT41 差，只用来兜底
      if (isnan(gWin.tC)) {
        gWin.tC    = t;
        gWin.rhPct = rh;
        gWin.ahGm3 = yidunAbsHumidityGm3(t, rh);
      }
    }
  }
#endif
}

// 窗口结束前取一次"关掉湿度补偿"的对照读数。
// 目的：让看板上同时出现「补偿前 / 补偿后」两条线。
// 这是回应"你怎么证明处理了湿度交叉敏感"最直接的办法——把差值摆出来。
static void takeUncompensatedSnapshot() {
  if (!gSgp.ok()) return;
  gSgp.setAbsoluteHumidity(0.0f);
  delay(50);
  if (gSgp.measure()) {
    gWin.tvocRawSnapshot = (float)gSgp.tvoc();
    gWin.gotRawSnapshot  = true;
  }
  // 恢复补偿
  if (!isnan(gWin.ahGm3)) gSgp.setAbsoluteHumidity(gWin.ahGm3);
}

// ---------------------------------------------------------------------------
//  结束窗口 → 判定 → 执行 → 组包
// ---------------------------------------------------------------------------
static YidunPacket finishWindow(uint32_t now) {
  gWin.open = false;

  YidunPacket p;
  fillDefaults(p);
  p.seq     = ++gSeq;
  p.uptimeS = now / 1000UL;

  p.tC    = isnan(gWin.tC) ? 0.0f : gWin.tC;
  p.rhPct = isnan(gWin.rhPct) ? 0.0f : gWin.rhPct;
  p.ahGm3 = isnan(gWin.ahGm3) ? 0.0f : gWin.ahGm3;

  const float tvocComp =
      (gWin.sgpCount > 0) ? (float)(gWin.tvocSum / (double)gWin.sgpCount) : 0.0f;
  p.tvocComp = tvocComp;
  p.tvocRaw  = gWin.gotRawSnapshot ? gWin.tvocRawSnapshot : tvocComp;
  p.co2eq    = (gWin.sgpCount > 0) ? (float)(gWin.co2eqSum / (double)gWin.sgpCount) : 0.0f;
  p.co2Ndir  = gWin.co2Valid ? gWin.co2Ndir : 0.0f;

  p.batteryMv = gPower.batteryMv();
  p.flags     = 0;
  if (gWin.co2Valid) p.flags |= FLAG_NDIR_PRESENT;

  // 传感器健康判定：连续多轮失败才算故障，避免偶发 CRC 错误就报故障
  const bool roundFailed = (gWin.sgpCount == 0) || isnan(gWin.tC);
  if (roundFailed) {
    if (gSensorFaultCnt < 255) ++gSensorFaultCnt;
  } else if (gSensorFaultCnt > 0) {
    --gSensorFaultCnt;
  }

  RiskOutput r;
  if (gSensorFaultCnt >= 3) {
    gSensorFault = true;
    r.score = 0.0f;
    r.state = RISK_SENSOR_FAULT;
    r.ruleHits = 0;
    r.baselineValid = gRisk.baselineValid();
    r.feat = RiskFeatures{1, 0, 0, 10, 0};
  } else {
    gSensorFault = false;
    RiskInputs in;
    in.tC        = p.tC;
    in.rhPct     = p.rhPct;
    in.ahGm3     = p.ahGm3;
    in.tvocComp  = p.tvocComp;
    in.co2eq     = p.co2eq;
    in.ndirValid = gWin.co2Valid;
    in.co2Ndir   = p.co2Ndir;
    in.nowMs     = now;
    in.disturbed = gDoor.disturbed(now);
    r = gRisk.update(in);
  }

  p.score          = r.score;
  p.state          = (uint8_t)r.state;
  p.slopePpbPerMin = gRisk.lastSlopePpbPerMin();

  if (gRisk.baselineValid() && gRisk.baselineAgeDays() > 7)
    p.flags |= FLAG_BASELINE_STALE;
  if (gSensorFault) p.flags |= FLAG_SENSOR_FAULT;
  if (p.batteryMv < BAT_LOW_MV) p.flags |= FLAG_LOW_BATTERY;
  if (r.ruleHits != 0) p.flags |= FLAG_RULE_OVERRIDE;

  const bool fanSenseValid = gFanCurrent.valid();
  const bool fanFlowing = fanSenseValid &&
                          (gFanCurrent.currentA() >= FAN_CURRENT_MIN_A);
  gActuator.service(now, (RiskState)p.state, p.score, fanSenseValid, fanFlowing);
  p.relayMask = gActuator.mask();

  if (gActuator.interlockTripped())          p.flags |= FLAG_INTERLOCK;
  if (gActuator.interventionIneffective())   p.flags |= FLAG_INEFFECTIVE;

  // ---- 现场升级件：门磁 / 风机电流 / 粮堆温度 ----
  p.fanCurrentMa = gFanCurrent.valid() ? gFanCurrent.currentMa() : 0;
  p.grainT1 = gGrain.valid(0) ? gGrain.tempC(0) : 0.0f;
  p.grainT2 = gGrain.valid(1) ? gGrain.tempC(1) : 0.0f;
  p.grainT3 = gGrain.valid(2) ? gGrain.tempC(2) : 0.0f;
  p.flags2 = 0;
  if (gDoor.open())                     p.flags2 |= FLAG2_DOOR_OPEN;
  if (gDoor.disturbed(now))             p.flags2 |= FLAG2_DOOR_DISTURB;
  if (gFanCurrent.present())            p.flags2 |= FLAG2_FAN_SENSE_PRESENT;
  if (gFanCurrent.valid())              p.flags2 |= FLAG2_FAN_CURRENT_VALID;
  if (gActuator.fanFault())             p.flags2 |= FLAG2_FAN_NO_CURRENT;
  if (gGrain.valid(0))                  p.flags2 |= FLAG2_GRAIN1_VALID;
  if (gGrain.valid(1))                  p.flags2 |= FLAG2_GRAIN2_VALID;
  if (gGrain.valid(2))                  p.flags2 |= FLAG2_GRAIN3_VALID;

  gLastPkt    = p;
  gHavePkt    = true;
  gLastState  = p.state;
  gLastCycleMs = now;

  gHistory.push(historyFromPacket(p, now));
  gLog.append(p);

  return p;
}

// ---------------------------------------------------------------------------
//  节点主循环
// ---------------------------------------------------------------------------
static void nodeLoop(uint32_t now) {
  // 现场升级件：门磁去抖、地温探头异步转换、风机电流轮询
#if defined(YIDUN_HAS_DOOR)
  gDoor.service(now);
#endif
#if defined(YIDUN_HAS_GRAIN_TEMP)
  gGrain.service(now);
#endif
#if defined(YIDUN_HAS_FAN_CURRENT)
  if (gLastFanSampleMs == 0 || (now - gLastFanSampleMs) >= FAN_CURRENT_SAMPLE_MS) {
    gLastFanSampleMs = now;
    gFanCurrent.sample();
  }
#endif

  // 按钮：短按静音 / 长按重标定
  static uint32_t btnDownMs = 0;
  static bool     btnPrev   = false;
  const bool btnNow = (digitalRead(PIN_BTN) == LOW);

  if (btnNow && !btnPrev) btnDownMs = now;
  if (!btnNow && btnPrev) {
    const uint32_t held = now - btnDownMs;
    if (held > 3000) {
      gRisk.forceRecalibration();
      gWin.open = false;
      gAlert.setMute(false);
      gMuted = false;
      DBG("btn: force recalibration");
    } else if (held > 50) {
      gMuted = !gMuted;
      gAlert.setMute(gMuted);
      DBG("btn: mute=%d", (int)gMuted);
    }
  }
  btnPrev = btnNow;

  // 没有正在进行的采样桶就立刻开一个。
  // 常供电工况下桶是"首尾相接"的，等于连续采样、每 REPORT_PERIOD_S 出一次判定；
  // 电池工况下桶结束就睡，等价于周期唤醒。
  if (!gWin.open) openWindow(now);

  serviceWindow(now);

  if (now - gWin.startMs >= YIDUN_BUCKET_MS) {
    takeUncompensatedSnapshot();
    const YidunPacket p = finishWindow(now);

    gLink.broadcast(p);

#if defined(YIDUN_HAS_4G)
    if (p.state == RISK_ALERT) {
      char msg[120];
      snprintf(msg, sizeof(msg),
               "YIDUN node%d ALERT score=%.2f T=%.1f RH=%.0f VOC=%.0f",
               (int)p.nodeId, p.score, p.tC, p.rhPct, p.tvocComp);
      gCell.sendSms(GSM_SMS_TARGET, msg);
    }
#endif
  }

  const bool fanSenseValid = gFanCurrent.valid();
  const bool fanFlowing = fanSenseValid &&
                          (gFanCurrent.currentA() >= FAN_CURRENT_MIN_A);
  gActuator.service(now, (RiskState)gLastState, gLastPkt.score,
                    fanSenseValid, fanFlowing);
  gAlert.service(now, (RiskState)gLastState, gMuted);
  gPower.updateChargeEnable();

#if !YIDUN_NODE_WEB
  // 电池工况：一轮采完就进入深度睡眠，靠 RTC 定时器唤醒。
  // 深睡期间 GPIO 输出会被悬空，所以必须先 hold，否则风扇会自己停。
  if (!gWin.open) {
    const uint32_t awakeMs = (uint32_t)REPORT_PERIOD_S * 1000UL;
    const uint32_t sleepUs =
        (awakeMs > ACTIVE_WINDOW_MS) ? (awakeMs - ACTIVE_WINDOW_MS) * 1000UL : 0;

    // 睡眠时长为 0 说明配置不自洽（周期 <= 采样窗口），此时宁可常开也不要
    // 调用 esp_sleep_enable_timer_wakeup(0)——那会立刻唤醒，形成忙等。
    if (sleepUs >= 1000UL) {
      gpio_hold_en((gpio_num_t)PIN_RELAY_FAN);
      gpio_hold_en((gpio_num_t)PIN_RELAY_DEHUM);
      gpio_deep_sleep_hold_en();

      DBG("sleep: %lu ms", (unsigned long)(sleepUs / 1000UL));
      Serial.flush();
      esp_sleep_enable_timer_wakeup(sleepUs);
      esp_deep_sleep_start();
    }
  }
#endif
}

// ---------------------------------------------------------------------------
//  网关：接收上报
// ---------------------------------------------------------------------------
static void onPacket(const uint8_t* mac, const YidunPacket& p) {
  (void)mac;

  gLastPkt = p;
  gHavePkt = true;
  gLastCycleMs = millis();

  // 按 nodeId 归档：同一网关下多个库房的节点不会互相覆盖
  if (p.nodeId <= 32) {
    gNodes[p.nodeId].used   = true;
    gNodes[p.nodeId].pkt    = p;
    gNodes[p.nodeId].lastMs = millis();
  }

  gHistory.push(historyFromPacket(p, millis()));
  gLog.append(p);

  if (p.state == RISK_ALERT) {
    DBG("gw: ALERT from node %u score=%.2f", (unsigned)p.nodeId, p.score);
#if defined(YIDUN_HAS_4G)
    char msg[120];
    snprintf(msg, sizeof(msg),
             "YIDUN node%d ALERT score=%.2f T=%.1f RH=%.0f VOC=%.0f",
             (int)p.nodeId, p.score, p.tC, p.rhPct, p.tvocComp);
    gCell.sendSms(GSM_SMS_TARGET, msg);
#endif
  }

  gAlert.service(millis(), (RiskState)p.state, gMuted);
}

// ---------------------------------------------------------------------------
//  看板 API
// ---------------------------------------------------------------------------
static String apiStatus() {
  char buf[1200];
  const YidunPacket& p = gLastPkt;
  const uint32_t ageS  = (millis() - gLastCycleMs) / 1000UL;
  const uint8_t grainMask = gGrain.validMask();
  const float grain1 = gGrain.valid(0) ? gGrain.tempC(0) : 0.0f;
  const float grain2 = gGrain.valid(1) ? gGrain.tempC(1) : 0.0f;
  const float grain3 = gGrain.valid(2) ? gGrain.tempC(2) : 0.0f;

  snprintf(buf, sizeof(buf),
           "{\"role\":\"%s\",\"nodeId\":%u,\"seq\":%u,\"uptime\":%lu,"
           "\"state\":\"%s\",\"stateCode\":%u,\"score\":%.3f,"
           "\"t\":%.2f,\"rh\":%.1f,\"ah\":%.2f,"
           "\"tvoc\":%.0f,\"tvocRaw\":%.0f,\"co2eq\":%.0f,\"co2\":%.0f,"
           "\"bat\":%u,\"batPct\":%u,\"relay\":%u,"
           "\"fan\":%d,\"dehum\":%d,\"flags\":%u,"
           "\"flags2\":%u,\"doorOpen\":%d,\"doorDisturbed\":%d,"
           "\"fanMa\":%u,\"fanSenseOk\":%d,\"fanValid\":%d,\"fanNoCurrent\":%d,"
           "\"grainMask\":%u,\"grainT1\":%.1f,\"grainT2\":%.1f,\"grainT3\":%.1f,"
           "\"baselineOk\":%d,\"baseline\":%.0f,\"baseAgeD\":%lu,"
           "\"lastAgeS\":%lu,\"muted\":%d,\"fault\":%d,"
           "\"interlock\":%d,\"ineffective\":%d,"
           "\"espnowTx\":%lu,\"espnowRx\":%lu,\"espnowErr\":%lu,"
           "\"hasNdir\":%d,\"has4g\":%d,\"ap\":\"%s\",\"ip\":\"%s\"}",
           roleName(), (unsigned)p.nodeId, (unsigned)p.seq,
           (unsigned long)(millis() / 1000UL), riskStateName(p.state),
           (unsigned)p.state, p.score, p.tC, p.rhPct, p.ahGm3, p.tvocComp,
           p.tvocRaw, p.co2eq, p.co2Ndir, (unsigned)p.batteryMv,
           (unsigned)gPower.batteryPercent(), (unsigned)p.relayMask,
           gActuator.fanOn() ? 1 : 0, gActuator.dehumOn() ? 1 : 0,
           (unsigned)p.flags,
           (unsigned)p.flags2, gDoor.open() ? 1 : 0,
           gDoor.disturbed(millis()) ? 1 : 0,
           (unsigned)gFanCurrent.currentMa(), gFanCurrent.present() ? 1 : 0,
           gFanCurrent.valid() ? 1 : 0,
           gActuator.fanFault() ? 1 : 0,
           (unsigned)grainMask, grain1, grain2, grain3,
           gRisk.baselineValid() ? 1 : 0, gRisk.baselineTvoc(),
           (unsigned long)gRisk.baselineAgeDays(), (unsigned long)ageS,
           gMuted ? 1 : 0, gSensorFault ? 1 : 0,
           gActuator.interlockTripped() ? 1 : 0,
           gActuator.interventionIneffective() ? 1 : 0,
           (unsigned long)gLink.sentCount(), (unsigned long)gLink.recvCount(),
           (unsigned long)gLink.failCount(),
#if defined(YIDUN_HAS_SCD41)
           1,
#else
           0,
#endif
#if defined(YIDUN_HAS_4G)
           1,
#else
           0,
#endif
           gWeb.apSsid().c_str(), WiFi.softAPIP().toString().c_str());

  return String(buf);
}

// 网关侧：列出所有已上报过的节点，供"一片库房"级别的总览使用。
// 村/合作社场景下，这一页比单节点曲线更能说明"可复制性"。
static String apiNodes() {
  String out;
  out.reserve(64 + 33 * 260);
  out += '[';

  bool first = true;
  for (uint8_t i = 1; i <= 32; ++i) {
    if (!gNodes[i].used) continue;
    const YidunPacket& p = gNodes[i].pkt;

    char buf[320];
    snprintf(buf, sizeof(buf),
             "%s{\"nodeId\":%u,\"state\":\"%s\",\"score\":%.3f,\"t\":%.2f,"
             "\"rh\":%.1f,\"tvoc\":%.0f,\"bat\":%u,\"relay\":%u,\"seq\":%u,"
             "\"ageS\":%lu,\"flags2\":%u,\"door\":%d,\"fanMa\":%u,"
             "\"g1\":%.1f,\"g2\":%.1f,\"g3\":%.1f}",
             first ? "" : ",", (unsigned)i, riskStateName(p.state), p.score,
             p.tC, p.rhPct, p.tvocComp, (unsigned)p.batteryMv,
             (unsigned)p.relayMask, (unsigned)p.seq,
             (unsigned long)((millis() - gNodes[i].lastMs) / 1000UL),
             (unsigned)p.flags2, (p.flags2 & FLAG2_DOOR_OPEN) ? 1 : 0,
             (unsigned)p.fanCurrentMa, p.grainT1, p.grainT2, p.grainT3);
    out += buf;
    first = false;
  }

  out += ']';
  return out;
}

// ---------------------------------------------------------------------------
//  setup / loop
// ---------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(200);
  DBG("=== YIDUN %s ===", roleName());

#if defined(YIDUN_DUTY_CYCLE)
  gpio_deep_sleep_hold_dis();
  gpio_hold_dis((gpio_num_t)PIN_RELAY_FAN);
  gpio_hold_dis((gpio_num_t)PIN_RELAY_DEHUM);
#endif

  pinMode(PIN_BTN, INPUT_PULLUP);

#if defined(YIDUN_HAS_DOOR)
  gDoor.begin();
#endif
#if defined(YIDUN_HAS_GRAIN_TEMP)
  gGrain.begin();
#endif

  gPower.begin();
  initSensors();
#if defined(YIDUN_HAS_FAN_CURRENT)
  gFanCurrent.begin(gBus);
#endif
  // 上电后 15 s 内的 SGP30 读数不可信（MOX 加热与算法都在收敛），直接丢弃
  gBootWarmUntil = millis() + SGP30_WARMUP_MS;
  gRisk.begin();
  gActuator.begin();
  gAlert.begin();
  gHistory.begin();
  gLog.begin();

#if YIDUN_ROLE == YIDUN_ROLE_NODE
  gLink.begin(ESPNOW_CHANNEL, YIDUN_NODE_WEB != 0);
#else
  gLink.begin(ESPNOW_CHANNEL, true);
  gLink.onReceive(onPacket);
#endif

  // 看板
#if YIDUN_ROLE == YIDUN_ROLE_GATEWAY
  LocalWeb::Api api;
  api.status    = []() { return apiStatus(); };
  api.history   = [](size_t n) { return gHistory.toJson(n); };
  api.logs      = [](size_t n) { return gLog.readRecent(n); };
  api.relay     = [](uint8_t mask, uint32_t hold) {
    gActuator.manualOverride(mask, millis(), hold == 0 ? 120000UL : hold);
    return true;
  };
  api.recalibrate = []() { gRisk.forceRecalibration(); return true; };
  api.mute        = [](bool on) { gMuted = on; gAlert.setMute(on); };
  api.clearLogs   = []() { return gLog.clear(); };
  api.nodes       = []() { return apiNodes(); };
  gWeb.begin(api, true);
#elif YIDUN_NODE_WEB
  LocalWeb::Api api;
  api.status    = []() { return apiStatus(); };
  api.history   = [](size_t n) { return gHistory.toJson(n); };
  api.logs      = [](size_t n) { return gLog.readRecent(n); };
  api.relay     = [](uint8_t mask, uint32_t hold) {
    gActuator.manualOverride(mask, millis(), hold == 0 ? 120000UL : hold);
    return true;
  };
  api.recalibrate = []() { gRisk.forceRecalibration(); return true; };
  api.mute        = [](bool on) { gMuted = on; gAlert.setMute(on); };
  api.clearLogs   = []() { return gLog.clear(); };
  api.nodes       = []() { return apiNodes(); };
  gWeb.begin(api, true);
#endif

#if defined(YIDUN_HAS_4G)
  gCell.begin();
#endif

  // 样例桶是首尾相接的，这里只用来初始化"数据年龄"的显示
  gLastCycleMs = millis();
  DBG("setup done");
}

void loop() {
  const uint32_t now = millis();

#if YIDUN_ROLE == YIDUN_ROLE_NODE
  nodeLoop(now);
#else
  // 网关：没有上报超过 3 个周期就视为节点失联，这里只做显示降级，
  // 不去"补救"——记住，节点的判定不依赖网关。
  if (gHavePkt && (now - gLastCycleMs) > (uint32_t)REPORT_PERIOD_S * 3000UL) {
    // 保持最后一次已知状态，由前端根据 lastAgeS 显示"数据陈旧"
  }
  gAlert.service(now, (RiskState)gLastPkt.state, gMuted);
  gPower.updateChargeEnable();
#endif

#if (YIDUN_ROLE == YIDUN_ROLE_GATEWAY) || YIDUN_NODE_WEB
  gWeb.handle();
#endif

  delay(5);
}
