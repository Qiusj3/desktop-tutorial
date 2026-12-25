#include "actuator.h"

#include "config.h"

void Actuator::begin() {
  pinMode(PIN_RELAY_FAN, OUTPUT);
  pinMode(PIN_RELAY_DEHUM, OUTPUT);
  digitalWrite(PIN_RELAY_FAN, LOW);
  digitalWrite(PIN_RELAY_DEHUM, LOW);

  const uint32_t now = millis();
  fanOffSince_      = now;
  lastBurstSwapMs_  = now;
  DBG("actuator: ready");
}

void Actuator::applyOutputs() {
  digitalWrite(PIN_RELAY_FAN,   fanOn_   ? HIGH : LOW);
  digitalWrite(PIN_RELAY_DEHUM, dehumOn_ ? HIGH : LOW);
}

void Actuator::setFan(bool on) {
  if (on && !fanOn_) fanOnSince_ = millis();
  if (!on) fanFault_ = false;
  fanOn_ = on;
  applyOutputs();
}

void Actuator::setDehum(bool on) {
  dehumOn_ = on;
  applyOutputs();
}

bool Actuator::manualActive(uint32_t nowMs) const {
  if (!manual_ || manualUntil_ == 0) return false;
  return (int32_t)(manualUntil_ - nowMs) > 0;
}

void Actuator::manualOverride(uint8_t relayMask, uint32_t nowMs, uint32_t holdMs) {
  manual_     = true;
  manualMask_ = relayMask;
  manualUntil_ = (holdMs == 0) ? 0 : (nowMs + holdMs);
  if (holdMs == 0) manual_ = false;

  const bool wasFanOn = fanOn_;
  fanOn_   = (relayMask & RELAY_FAN) != 0;
  dehumOn_ = (relayMask & RELAY_DEHUM) != 0;
  if (fanOn_ && !wasFanOn) fanOnSince_ = nowMs;
  if (!fanOn_) fanFault_ = false;
  applyOutputs();
  DBG("actuator: manual mask=%u hold=%lums", relayMask, (unsigned long)holdMs);
}

void Actuator::updateFanFeedback(uint32_t nowMs, bool senseValid, bool flowing) {
  if (!fanOn_ || !senseValid) {
    fanFault_ = false;
    return;
  }
  if (fanOnSince_ == 0) fanOnSince_ = nowMs;
  if (nowMs - fanOnSince_ < FAN_START_GRACE_MS) return;  // 启动/继电器吸合宽限
  fanFault_ = !flowing;
}

void Actuator::service(uint32_t nowMs, RiskState state, float score,
                       bool fanSenseValid, bool fanFlowing) {
  // ---------- 手动覆盖优先 ----------
  if (manualActive(nowMs)) {
    const bool wasFanOn = fanOn_;
    fanOn_   = (manualMask_ & RELAY_FAN) != 0;
    dehumOn_ = (manualMask_ & RELAY_DEHUM) != 0;
    if (fanOn_ && !wasFanOn) fanOnSince_ = nowMs;
    applyOutputs();
    updateFanFeedback(nowMs, fanSenseValid, fanFlowing);
    return;
  }
  if (manual_) {
    manual_ = false;
    DBG("actuator: manual override expired, back to auto");
  }

  // ---------- 联锁冷却解除 ----------
  if (interlock_ && (int32_t)(nowMs - interlockUntil_) >= 0) {
    interlock_ = false;
    fanOffSince_ = nowMs;
    DBG("actuator: interlock released");
  }

  // ---------- 按状态决定期望动作 ----------
  bool wantFan   = false;
  bool wantDehum = false;

  switch (state) {
    case RISK_CRITICAL: {
      // 间歇通风：空气交换需要时间，连续吹既费电又让湿度读数失真
      const uint32_t period = FAN_BURST_ON_MS + FAN_BURST_OFF_MS;
      wantFan   = (nowMs % period) < FAN_BURST_ON_MS;
      wantDehum = false;
      break;
    }
    case RISK_ALERT:
      wantFan   = true;
      wantDehum = true;
      break;
    case RISK_NORMAL:
    case RISK_CALIBRATING:
    case RISK_SENSOR_FAULT:
    default:
      wantFan   = false;
      wantDehum = false;
      break;
  }

  // ---------- 联锁：连续运行上限 ----------
  if (interlock_) {
    wantFan   = false;
    wantDehum = false;
  } else if (wantFan) {
    if (!fanOn_) {
      fanOnSince_ = nowMs;
    } else if (nowMs - fanOnSince_ > FAN_MAX_CONTINUOUS_MS) {
      interlock_      = true;
      interlockUntil_ = nowMs + FAN_COOLDOWN_MS;
      wantFan         = false;
      wantDehum       = false;
      DBG("actuator: INTERLOCK — fan ran %lu min, cooling down",
          (unsigned long)((nowMs - fanOnSince_) / 60000UL));
    }
  } else {
    fanOnSince_ = 0;
  }

  // ---------- 干预无效检测 ----------
  if (state == RISK_ALERT) {
    if (alertEnterMs_ == 0) {
      alertEnterMs_    = nowMs;
      alertEnterScore_ = score;
    } else if (!ineffective_ && !fanFault_ &&
               (nowMs - alertEnterMs_) >= INEFFECTIVE_WINDOW_MS) {
      if ((alertEnterScore_ - score) < INEFFECTIVE_DROP_MIN) {
        ineffective_ = true;
        DBG("actuator: intervention ineffective after %lu min (score %.2f -> %.2f)",
            (unsigned long)((nowMs - alertEnterMs_) / 60000UL),
            alertEnterScore_, score);
      }
    }
  } else if (state == RISK_NORMAL) {
    alertEnterMs_    = 0;
    alertEnterScore_ = 0.0f;
    ineffective_     = false;
  }

  // ---------- 应用 ----------
  if (wantFan != fanOn_ || wantDehum != dehumOn_) {
    fanOn_   = wantFan;
    dehumOn_ = wantDehum;
    applyOutputs();
  }
  updateFanFeedback(nowMs, fanSenseValid, fanFlowing);
}
