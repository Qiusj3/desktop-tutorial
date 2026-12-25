#include "power.h"

#include "config.h"

static uint16_t medianOf9(uint16_t* v) {
  for (int i = 1; i < 9; ++i) {
    uint16_t key = v[i];
    int j = i - 1;
    while (j >= 0 && v[j] > key) {
      v[j + 1] = v[j];
      --j;
    }
    v[j + 1] = key;
  }
  return v[4];
}

void Power::begin() {
  pinMode(PIN_CHG_EN, OUTPUT);
  digitalWrite(PIN_CHG_EN, HIGH);

  analogReadResolution(12);
  // 不显式设置衰减：ESP32 Arduino core 默认就是 ~11 dB 档（满量程约 3.1 V），
  // 而且不同核心版本对 ADC_11db / ADC_ATTEN_DB_12 的命名不一致，
  // 硬写反而会导致跨版本编译失败。

  batteryMv();          // 预热一次，建立滤波初值
  batteryTempC();
}

uint16_t Power::batteryMv() {
  uint16_t samples[9];
  for (int i = 0; i < 9; ++i) {
    samples[i] = (uint16_t)analogReadMilliVolts(PIN_BAT_ADC);
    delay(2);
  }
  const uint16_t raw = medianOf9(samples);
  uint16_t mv = (uint16_t)((float)raw * BAT_DIVIDER_RATIO + 0.5f);

  if (mv > 4300) mv = 4300;  // 分压电阻虚焊时防止报出离谱值

  mvFiltered_ = (mvFiltered_ == 0) ? mv : (uint16_t)(mvFiltered_ * 0.85f + mv * 0.15f);
  return mvFiltered_;
}

float Power::batteryTempC() {
  uint16_t samples[9];
  for (int i = 0; i < 9; ++i) {
    samples[i] = (uint16_t)analogReadMilliVolts(PIN_NTC_ADC);
    delay(2);
  }
  const float vadc = (float)medianOf9(samples) / 1000.0f;  // V

  // 分压上端接 VDD(3.3V)，下端接 NTC 到地
  const float vdd = 3.3f;
  if (vadc <= 0.001f || vadc >= vdd - 0.001f) {
    return tempFiltered_;  // 开路/短路：保持上一次值，由自检逻辑报故障
  }
  const float rNtc = NTC_R_TOP * vadc / (vdd - vadc);

  // B 参数方程：1/T = 1/T0 + (1/B) * ln(R/R25)
  const float t0 = 298.15f;
  const float invT = 1.0f / t0 + (1.0f / NTC_BETA) * logf(rNtc / NTC_R25);
  float tC = 1.0f / invT - 273.15f;

  if (tC < -40.0f) tC = -40.0f;
  if (tC > 85.0f)  tC = 85.0f;

  tempFiltered_ = tempFiltered_ * 0.8f + tC * 0.2f;
  return tempFiltered_;
}

bool Power::chargeAllowed() {
  const float t = batteryTempC();
  return (t >= CHG_MIN_TEMP_C) && (t <= CHG_MAX_TEMP_C);
}

void Power::updateChargeEnable() {
  // 低温禁充 + 满电停充
  const bool tempOk = chargeAllowed();
  const bool notFull = batteryMv() < BAT_FULL_MV;
  digitalWrite(PIN_CHG_EN, (tempOk && notFull) ? HIGH : LOW);
}

uint8_t Power::batteryPercent() {
  const uint16_t mv = batteryMv();
  if (mv <= BAT_EMPTY_MV) return 0;
  if (mv >= BAT_FULL_MV)  return 100;
  return (uint8_t)((mv - BAT_EMPTY_MV) * 100UL / (BAT_FULL_MV - BAT_EMPTY_MV));
}
