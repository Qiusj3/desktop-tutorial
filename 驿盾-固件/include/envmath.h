#pragma once
// =============================================================================
//  环境物理量换算（纯数学，无依赖）
//
//  两个公式在答辩里会被问：
//    - 为什么用 Magnus 公式而不是查表？→ 因为 ESP32 有 FPU，一次性计算比
//      查表的精度损失小，且代码短；
//    - 露点差（T - Td）为什么是比相对湿度更好的指标？→ 因为露点只跟绝对
//      含水量有关，不随温度变化。同一批粮，白天 30 ℃/70%RH 和夜里 20 ℃/85%RH
//      的 RH 差很多，但露点可能一样。用露点差判断「会不会结露」才不会被
//      昼夜温差带偏。
// =============================================================================
#include <math.h>

static inline float yidunClampf(float v, float lo, float hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

// 饱和水汽压（Magnus），hPa
static inline float yidunSatVaporHpa(float tC) {
  return 6.112f * expf(17.62f * tC / (243.12f + tC));
}

// 露点温度，℃
static inline float yidunDewPointC(float tC, float rhPct) {
  const float rh = yidunClampf(rhPct, 1.0f, 100.0f);
  const float a = 17.62f;
  const float b = 243.12f;
  const float g = logf(rh / 100.0f) + a * tC / (b + tC);
  return b * g / (a - g);
}

// 绝对湿度，g/m³ —— SGP30 片上补偿的输入量
static inline float yidunAbsHumidityGm3(float tC, float rhPct) {
  const float rh = yidunClampf(rhPct, 0.0f, 100.0f);
  return 6.112f * expf(17.62f * tC / (243.12f + tC)) * rh * 2.1674f /
         (273.15f + tC);
}
