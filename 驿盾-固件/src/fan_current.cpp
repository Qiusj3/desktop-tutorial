#include "fan_current.h"

#include <math.h>

#include "config.h"

// INA219: 32 V 总线、PGA ±320 mV、ADC 12 bit、连续采样。常用配置字。
static const uint16_t INA219_CONFIG_VALUE = 0x399F;
static const uint8_t  INA219_REG_CONFIG   = 0x00;
static const uint8_t  INA219_REG_SHUNT_V  = 0x01;

void FanCurrent::begin(TwoWire& bus) {
  bus_     = &bus;
  present_ = false;
  valid_   = false;
  currentA_ = 0.0f;

  if (!writeReg(INA219_REG_CONFIG, INA219_CONFIG_VALUE)) {
    DBG("ina219: absent at 0x%02X", INA219_ADDR);
    return;
  }
  delay(1);
  uint16_t cfg = 0;
  if (!readReg(INA219_REG_CONFIG, cfg)) {
    DBG("ina219: config readback failed");
    return;
  }
  present_ = true;
  DBG("ina219: ok at 0x%02X, cfg=0x%04X", INA219_ADDR, (unsigned)cfg);
}

bool FanCurrent::writeReg(uint8_t reg, uint16_t value) {
  if (bus_ == nullptr) return false;
  bus_->beginTransmission((uint8_t)INA219_ADDR);
  bus_->write((uint8_t)reg);
  bus_->write((uint8_t)((value >> 8) & 0xFF));
  bus_->write((uint8_t)(value & 0xFF));
  return bus_->endTransmission(true) == 0;
}

bool FanCurrent::readReg(uint8_t reg, uint16_t& value) {
  if (bus_ == nullptr) return false;
  bus_->beginTransmission((uint8_t)INA219_ADDR);
  bus_->write((uint8_t)reg);
  if (bus_->endTransmission(false) != 0) return false;
  if (bus_->requestFrom((uint8_t)INA219_ADDR, (size_t)2, true) != 2) return false;
  const uint8_t hi = bus_->read();
  const uint8_t lo = bus_->read();
  value = (uint16_t)(((uint16_t)hi << 8) | lo);
  return true;
}

bool FanCurrent::sample() {
  if (!present_) {
    valid_ = false;
    return false;
  }

  uint16_t raw = 0;
  if (!readReg(INA219_REG_SHUNT_V, raw)) {
    valid_ = false;
    return false;
  }

  // 分流电压有符号：正向电流对应正的分流电压；接线反了取绝对值。
  const int16_t shuntRaw = (int16_t)raw;
  const float shuntV = (float)shuntRaw * 0.00001f;   // 10 µV / LSB
  const float amps = fabsf(shuntV / INA219_SHUNT_OHMS);
  currentA_ = (amps > 100.0f) ? 100.0f : amps;         // 明显异常时钳位
  valid_ = true;
  return true;
}

uint16_t FanCurrent::currentMa() const {
  if (!valid_) return 0;
  const float ma = currentA_ * 1000.0f;
  if (ma < 0.0f) return 0;
  if (ma > 65535.0f) return 65535;
  return (uint16_t)(ma + 0.5f);
}
