#include "sht41.h"

#include "config.h"
#include "sensirion_crc.h"

// SHT4x 命令字
static constexpr uint8_t SHT4X_MEASURE_HIGH  = 0xFD;  // 最大 8.3 ms
static constexpr uint8_t SHT4X_MEASURE_MID   = 0xF6;  // 最大 4.5 ms
static constexpr uint8_t SHT4X_MEASURE_LOW   = 0xE0;  // 最大 1.6 ms
static constexpr uint8_t SHT4X_SERIAL        = 0x89;
static constexpr uint8_t SHT4X_SOFT_RESET    = 0x94;

bool Sht41::begin(TwoWire& bus, uint8_t addr) {
  bus_  = &bus;
  addr_ = addr;

  // 软复位，保证从上一次异常状态里干净启动
  bus_->beginTransmission(addr_);
  bus_->write(SHT4X_SOFT_RESET);
  bus_->endTransmission();
  delay(3);

  // 探测：读完序列号即可确认器件在线
  bus_->beginTransmission(addr_);
  bus_->write(SHT4X_SERIAL);
  if (bus_->endTransmission() != 0) {
    ok_ = false;
    return false;
  }
  delay(2);
  if (bus_->requestFrom((uint16_t)addr_, (uint8_t)6) != 6) {
    ok_ = false;
    return false;
  }
  uint8_t raw[6];
  for (uint8_t i = 0; i < 6; ++i) raw[i] = bus_->read();
  ok_ = (sensirionCrc8(raw, 2) == raw[2]) && (sensirionCrc8(raw + 3, 2) == raw[5]);
  return ok_;
}

bool Sht41::read(float& tC, float& rhPct) {
  if (bus_ == nullptr) return false;

  bus_->beginTransmission(addr_);
  bus_->write(SHT4X_MEASURE_HIGH);
  if (bus_->endTransmission() != 0) {
    ++errCount_;
    ok_ = false;
    return false;
  }
  delay(10);  // 高精度模式最长 8.3 ms，留 10 ms 余量

  if (bus_->requestFrom((uint16_t)addr_, (uint8_t)6) != 6) {
    ++errCount_;
    ok_ = false;
    return false;
  }

  uint8_t b[6];
  for (uint8_t i = 0; i < 6; ++i) b[i] = bus_->read();

  if (sensirionCrc8(b, 2) != b[2] || sensirionCrc8(b + 3, 2) != b[5]) {
    ++errCount_;
    ok_ = false;
    return false;
  }

  const uint16_t tTicks  = ((uint16_t)b[0] << 8) | b[1];
  const uint16_t rhTicks = ((uint16_t)b[3] << 8) | b[4];

  // 数据手册给的线性化公式
  tC    = -45.0f + 175.0f * (float)tTicks / 65535.0f;
  rhPct = -6.0f  + 125.0f * (float)rhTicks / 65535.0f;

  if (rhPct < 0.0f)   rhPct = 0.0f;
  if (rhPct > 100.0f) rhPct = 100.0f;

  ok_ = true;
  return true;
}
