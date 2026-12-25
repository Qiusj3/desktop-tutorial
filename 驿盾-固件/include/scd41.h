#pragma once
// =============================================================================
//  SCD41 —— 光声 NDIR 真 CO2 传感器（I2C 0x62）  增强版
//
//  它存在的唯一意义：给出「真 CO2」，而不是 SGP30 那个由 tVOC 反推出来的
//  CO2eq。答辩时如果被问「你的 CO2 是多少、怎么来的」，这个区别就是分水岭。
//
//  呼吸作用会让密闭仓储的 CO2 单调上升，是比 tVOC 更干净的早期信号——
//  因为 CO2 几乎不存在「包装挥发物」这类干扰源。代价是贵（裸片约 65 元）
//  且要 5 s 才出第一帧。
//
//  未定义 YIDUN_HAS_SCD41 时，begin()/read() 恒返回 false，上层自动降级，
//  不会影响编译。
// =============================================================================
#include <Arduino.h>
#include <Wire.h>

class Scd41 {
 public:
  static constexpr uint8_t ADDR = 0x62;

  bool begin(TwoWire& bus);
  bool read(float& co2Ppm, float& tC, float& rhPct);

  bool     present() const { return present_; }
  uint32_t errorCount() const { return errCount_; }

 private:
  TwoWire* bus_       = nullptr;
  bool     present_   = false;
  bool     started_   = false;
  uint32_t startMs_   = 0;
  uint32_t errCount_  = 0;
};
