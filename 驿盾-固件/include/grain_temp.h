#pragma once
// =============================================================================
//  粮堆温度探头（DS18B20 ×3）
//
//  空气温度不等于粮堆温度。粮堆内部发热通常先在深层出现，等仓内空气
//  明显升温时已经晚了。这里给浅/中/深三个位置各一根 DS18B20，和 SHT41
//  的仓内空气温度分开记录，能回答三个新问题：
//    - 粮堆内部比空气高多少度？
//    - 哪一层先热？
//    - 粮堆温度是否已经接近仓内露点？
//
//  三根探头各占一根 1-Wire 总线，用 Skip-ROM 读取，不做 ROM 搜索：
//  现场换探头只需要插上，不用重新登记地址；坏一根也不影响另外两根。
//  代价是多用两个 GPIO，这在 ESP32-S3 上完全付得起。
// =============================================================================
#include <Arduino.h>

#include "config.h"

// 单根 1-Wire 总线上的 DS18B20。默认 12 bit，一次转换约 750 ms。
class Ds18b20 {
 public:
  void begin(uint8_t pin);
  bool startConversion();
  bool readC(float& outC);

 private:
  bool    reset();
  void    writeBit(uint8_t value);
  uint8_t readBit();
  void    writeByte(uint8_t value);
  uint8_t readByte();
  static uint8_t crc8(const uint8_t* data, uint8_t len);

  uint8_t pin_ = 0;
};

class GrainTemp {
 public:
  void begin();
  void service(uint32_t nowMs);

  uint8_t count() const { return GRAIN_TEMP_COUNT; }
  bool    valid(uint8_t index) const;
  float   tempC(uint8_t index) const;
  uint8_t validMask() const;

 private:
  Ds18b20 probes_[GRAIN_TEMP_COUNT];
  float   temp_[GRAIN_TEMP_COUNT] = {0, 0, 0};
  bool    valid_[GRAIN_TEMP_COUNT] = {false, false, false};
  bool     converting_  = false;
  uint32_t lastStartMs_ = 0;
  uint32_t convertDoneMs_ = 0;
};
