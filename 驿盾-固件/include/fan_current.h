#pragma once
// =============================================================================
//  风机电流反馈（INA219）
//
//  继电器"吸合"只说明控制侧给了信号，不说明风机真的在转。INA219 直接读
//  串联在 12 V 风机回路里的 0.1 Ω 分流电阻上的压降，用分流电压换算电流。
//
//  这里刻意只读分流电压寄存器，不依赖 INA219 的校准寄存器：
//    分流电压 LSB = 10 µV，电流 = 分流电压 / 分流电阻。
//  少一个需要配置的寄存器，也少一个不同克隆板校准值不一致的坑。
//
//  注意：只适用于直流风机。交流 220 V 风机不能直接接 INA219，需要用
//  电流互感器 + 隔离输出，否则既是测量问题，也是安全问题。
// =============================================================================
#include <Arduino.h>
#include <Wire.h>

class FanCurrent {
 public:
  void begin(TwoWire& bus);
  bool sample();

  bool     present() const { return present_; }
  bool     valid() const { return valid_; }
  float    currentA() const { return currentA_; }
  uint16_t currentMa() const;
  bool     flowing(float thresholdA) const { return valid_ && currentA_ >= thresholdA; }

 private:
  bool readReg(uint8_t reg, uint16_t& value);
  bool writeReg(uint8_t reg, uint16_t value);

  TwoWire* bus_      = nullptr;
  bool     present_  = false;
  bool     valid_    = false;
  float    currentA_ = 0.0f;
};
