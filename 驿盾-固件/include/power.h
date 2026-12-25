#pragma once
// =============================================================================
//  供电管理
//
//  三件事：
//    1. 电池电压采样（分压 + 中值滤波，避免 ADC 抖动）
//    2. 电池仓温度（NTC + B 参数方程）
//    3. 锂电低温禁充
//
//  第 3 条不是可选项。锂离子电池在 0 ℃ 以下充电会发生锂枝晶析出，
//  是真实的安全事故来源。乡村仓房冬天到零下是常态，必须有这个逻辑。
//  答辩时主动讲这一条，比讲十个「智能」字都有用。
// =============================================================================
#include <Arduino.h>

class Power {
 public:
  void begin();

  uint16_t batteryMv();
  float    batteryTempC();
  bool     chargeAllowed();
  uint8_t  batteryPercent();  // 粗略估算，仅用于看板显示

  void updateChargeEnable();

 private:
  uint16_t mvFiltered_ = 0;
  float    tempFiltered_ = 25.0f;
};
