#include "alert.h"

#include "config.h"

void AlertIndicator::setRgb(uint8_t r, uint8_t g, uint8_t b) {
  // ESP32 Arduino core 自带 WS2812 位操作实现，不需要额外库
  neopixelWrite(PIN_RGB, r, g, b);
}

void AlertIndicator::begin() {
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  setRgb(0, 0, 0);
  DBG("alert: ready");
}

void AlertIndicator::service(uint32_t nowMs, RiskState state, bool mute) {
  muted_ = mute;

  // 限制刷新率：WS2812 每次输出要关中断约 30 µs，1 kHz 刷新没有必要
  if (nowMs - lastTxMs_ < 40) return;
  lastTxMs_ = nowMs;

  const uint32_t t = nowMs % 2000;

  switch (state) {
    case RISK_NORMAL: {
      // 绿色缓慢呼吸：看一眼就知道"没事"
      const float phase = (float)(nowMs % 3000) / 3000.0f;
      // 三角波，避免引入 sin 的浮点开销
      const float tri = (phase < 0.5f) ? (phase * 2.0f) : (2.0f - phase * 2.0f);
      const uint8_t g = (uint8_t)(20 + 70 * tri);
      setRgb(0, g, 0);
      break;
    }
    case RISK_CALIBRATING: {
      // 蓝色慢闪：明确告诉用户"还在学这间库房的底子"
      setRgb(0, 0, (t < 500) ? 60 : 4);
      break;
    }
    case RISK_CRITICAL: {
      // 琥珀色 1 Hz 闪
      setRgb((t < 400) ? 220 : 0, (t < 400) ? 110 : 0, 0);
      break;
    }
    case RISK_ALERT: {
      // 红色 3 Hz 快闪
      const bool on = (nowMs % 330) < 165;
      setRgb(on ? 255 : 0, 0, 0);
      break;
    }
    case RISK_SENSOR_FAULT: {
      // 品红交替：传感器坏了，读数不可信，必须区分于"环境危险"
      const bool even = (nowMs / 500) % 2 == 0;
      setRgb(even ? 180 : 0, 0, even ? 0 : 180);
      break;
    }
    default:
      setRgb(0, 0, 0);
      break;
  }

  serviceBuzzer(nowMs, state);
}

void AlertIndicator::serviceBuzzer(uint32_t nowMs, RiskState state) {
  // 只有「腐败早期」且未静音才响。临界态不响——否则库房天天响，
  // 农户第一件事就是把喇叭线剪了，这是真实场景里最常见的失效。
  if (state != RISK_ALERT || muted_) {
    if (buzzerOn_) {
      noTone(PIN_BUZZER);
      buzzerOn_ = false;
    }
    return;
  }

  const uint32_t cycle = 2000;
  const uint32_t pos   = nowMs % cycle;
  const bool wantOn    = pos < 250;  // 250 ms 响 / 1750 ms 静

  if (wantOn != buzzerOn_) {
    if (wantOn) {
      tone(PIN_BUZZER, 2400);
    } else {
      noTone(PIN_BUZZER);
    }
    buzzerOn_ = wantOn;
  }
}
