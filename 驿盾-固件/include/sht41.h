#pragma once
// =============================================================================
//  SHT41 / SHT40 —— 数字温湿度传感器（I2C 0x44）
//
//  选它的理由（答辩口径）：
//    - ±1.8 %RH / ±0.2 ℃ 的精度，比 DHT22 高一个档，且不需要像 DHT 那样
//      苛刻的时序、也不会因为长线而丢包；
//    - 功耗极低（测量时 <500 µA，空闲 0.2 µA），适配太阳能节点；
//    - 同一颗芯片同时提供 SGP30 片上湿度补偿所需的绝对湿度输入，
//      这是「多传感融合」在本项目里唯一有物理意义的落点。
// =============================================================================
#include <Arduino.h>
#include <Wire.h>

class Sht41 {
 public:
  bool begin(TwoWire& bus, uint8_t addr = 0x44);

  // 返回 false 表示 I2C 失败或 CRC 校验失败；此时 out 参数不可用。
  bool read(float& tC, float& rhPct);

  bool     present()   const { return ok_; }
  uint32_t errorCount() const { return errCount_; }

 private:
  TwoWire* bus_     = nullptr;
  uint8_t  addr_    = 0x44;
  bool     ok_      = false;
  uint32_t errCount_ = 0;
};
