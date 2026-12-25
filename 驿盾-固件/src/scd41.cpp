#include "scd41.h"

#include "config.h"
#include "sensirion_crc.h"

#ifdef YIDUN_HAS_SCD41

static constexpr uint16_t SCD4X_START_PERIODIC  = 0x21B1;
static constexpr uint16_t SCD4X_STOP_PERIODIC   = 0x3F86;
static constexpr uint16_t SCD4X_READ_MEASURE    = 0xEC05;
static constexpr uint16_t SCD4X_WAKE_UP         = 0x36F6;
static constexpr uint16_t SCD4X_GET_VARIANT     = 0x3646;
static constexpr uint16_t SCD4X_SET_AMB_PRESS   = 0xE000;

static bool scdWriteCmd(TwoWire* bus, uint16_t cmd) {
  bus->beginTransmission(Scd41::ADDR);
  bus->write((uint8_t)(cmd >> 8));
  bus->write((uint8_t)(cmd & 0xFF));
  return bus->endTransmission() == 0;
}

bool Scd41::begin(TwoWire& bus) {
  bus_ = &bus;

  // 上电后默认处于低功耗周期模式，先唤醒（非低功耗模式下被忽略，无害）
  scdWriteCmd(bus_, SCD4X_WAKE_UP);
  delay(30);

  // 停掉可能正在跑的周期测量，保证从已知状态开始
  scdWriteCmd(bus_, SCD4X_STOP_PERIODIC);
  delay(500);

  uint16_t variant[2] = {0, 0};
  if (scdWriteCmd(bus_, SCD4X_GET_VARIANT)) {
    delay(2);
    if (bus_->requestFrom((uint16_t)ADDR, (uint8_t)6) == 6) {
      uint8_t b[6];
      for (uint8_t i = 0; i < 6; ++i) b[i] = bus_->read();
      if (sensirionCrc8(b, 2) == b[2] && sensirionCrc8(b + 3, 2) == b[5]) {
        variant[0] = ((uint16_t)b[0] << 8) | b[1];
        variant[1] = ((uint16_t)b[3] << 8) | b[4];
        // SCD4x 家族的 variant 高字节为 0x09
        present_ = ((variant[0] >> 8) == 0x09);
      }
    }
  }

  if (!present_) {
    present_ = false;
    return false;
  }

  // 环境气压：SCD4x 的单位是 hPa（不是 Pa），1000 hPa = 0x03E8。
  // 高海拔粮仓必须改成实测值，否则 CO2 读数会随海拔系统偏大（约 1%/100 m）。
  {
    uint8_t p[2] = {0x03, 0xE8};
    bus_->beginTransmission(ADDR);
    bus_->write((uint8_t)(SCD4X_SET_AMB_PRESS >> 8));
    bus_->write((uint8_t)(SCD4X_SET_AMB_PRESS & 0xFF));
    bus_->write(p[0]);
    bus_->write(p[1]);
    bus_->write(sensirionCrc8(p, 2));
    bus_->endTransmission();
  }
  delay(10);

  if (!scdWriteCmd(bus_, SCD4X_START_PERIODIC)) {
    present_ = false;
    return false;
  }
  delay(20);

  started_ = true;
  startMs_ = millis();
  return true;
}

bool Scd41::read(float& co2Ppm, float& tC, float& rhPct) {
  if (!present_ || !started_) return false;
  if (millis() - startMs_ < 5000) return false;  // 首帧需要 5 s

  if (!scdWriteCmd(bus_, SCD4X_READ_MEASURE)) {
    ++errCount_;
    return false;
  }
  delay(2);

  if (bus_->requestFrom((uint16_t)ADDR, (uint8_t)9) != 9) {
    ++errCount_;
    return false;
  }

  uint8_t b[9];
  for (uint8_t i = 0; i < 9; ++i) b[i] = bus_->read();
  for (uint8_t i = 0; i < 3; ++i) {
    if (sensirionCrc8(b + i * 3, 2) != b[i * 3 + 2]) {
      ++errCount_;
      return false;
    }
  }

  const uint16_t co2Raw = ((uint16_t)b[0] << 8) | b[1];
  const uint16_t tRaw   = ((uint16_t)b[3] << 8) | b[4];
  const uint16_t rhRaw  = ((uint16_t)b[6] << 8) | b[7];

  co2Ppm = (float)co2Raw;
  tC     = -45.0f + 175.0f * (float)tRaw / 65535.0f;
  rhPct  = -6.0f  + 125.0f * (float)rhRaw / 65535.0f;
  if (rhPct < 0.0f)   rhPct = 0.0f;
  if (rhPct > 100.0f) rhPct = 100.0f;
  return true;
}

#else  // 未启用：编译成空实现，上层自动降级

bool Scd41::begin(TwoWire&) { present_ = false; return false; }
bool Scd41::read(float&, float&, float&) { return false; }

#endif
