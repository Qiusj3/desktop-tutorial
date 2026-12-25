#include "sgp30.h"

#include "config.h"
#include "sensirion_crc.h"

// SGP30 命令字（与 Sensirion 数据手册 1.0 版一致）
static constexpr uint16_t SGP30_IAQ_INIT          = 0x2003;
static constexpr uint16_t SGP30_MEASURE_IAQ       = 0x2008;
static constexpr uint16_t SGP30_GET_IAQ_BASELINE  = 0x2010;
static constexpr uint16_t SGP30_SET_IAQ_BASELINE  = 0x201E;
static constexpr uint16_t SGP30_SET_ABS_HUMIDITY  = 0x2061;
static constexpr uint16_t SGP30_MEASURE_RAW       = 0x2050;
static constexpr uint16_t SGP30_GET_FEATURE_SET   = 0x202F;

bool Sgp30::writeCmd(uint16_t cmd) {
  bus_->beginTransmission(ADDR);
  bus_->write((uint8_t)(cmd >> 8));
  bus_->write((uint8_t)(cmd & 0xFF));
  return bus_->endTransmission() == 0;
}

bool Sgp30::writeCmdWithArg(uint16_t cmd, uint16_t arg) {
  const uint8_t hi   = (uint8_t)(arg >> 8);
  const uint8_t lo   = (uint8_t)(arg & 0xFF);
  const uint8_t body[2] = {hi, lo};
  const uint8_t crc  = sensirionCrc8(body, 2);

  bus_->beginTransmission(ADDR);
  bus_->write((uint8_t)(cmd >> 8));
  bus_->write((uint8_t)(cmd & 0xFF));
  bus_->write(hi);
  bus_->write(lo);
  bus_->write(crc);
  return bus_->endTransmission() == 0;
}

bool Sgp30::readWords(uint16_t* out, uint8_t count) {
  const uint8_t need = (uint8_t)(count * 3);
  if (bus_->requestFrom((uint16_t)ADDR, need) != need) return false;

  uint8_t buf[9];
  for (uint8_t i = 0; i < need; ++i) buf[i] = bus_->read();

  for (uint8_t i = 0; i < count; ++i) {
    const uint8_t* w = buf + i * 3;
    if (sensirionCrc8(w, 2) != w[2]) return false;
    out[i] = ((uint16_t)w[0] << 8) | w[1];
  }
  return true;
}

bool Sgp30::begin(TwoWire& bus) {
  bus_ = &bus;
  delay(500);  // 数据手册：上电后至少 0.5 s 才接受命令

  uint16_t ver = 0;
  if (!getFeatureSetVersion(ver)) {
    ok_ = false;
    return false;
  }

  // 0x0022 = SGP30；0x0020 = SGPC3。两者命令族相同，仅功耗档位不同。
  ok_ = (ver == 0x0022 || ver == 0x0020 || ver == 0x0021);
  return ok_;
}

bool Sgp30::getFeatureSetVersion(uint16_t& ver) {
  if (!writeCmd(SGP30_GET_FEATURE_SET)) return false;
  delay(2);
  uint16_t w = 0;
  if (!readWords(&w, 1)) return false;
  ver = w;
  return true;
}

bool Sgp30::initAirQuality() {
  if (!writeCmd(SGP30_IAQ_INIT)) return false;
  delay(15);  // 手册要求 15 ms
  return true;
}

bool Sgp30::measure() {
  if (!writeCmd(SGP30_MEASURE_IAQ)) {
    ++errCount_;
    ok_ = false;
    return false;
  }
  delay(12);  // 手册要求 12 ms

  uint16_t w[2] = {0, 0};
  if (!readWords(w, 2)) {
    ++errCount_;
    ok_ = false;
    return false;
  }

  co2eq_ = w[0];
  tvoc_  = w[1];
  ok_    = true;
  return true;
}

bool Sgp30::setAbsoluteHumidity(float gPerM3) {
  // SGP30 接受 mg/m³，uint16，上限 255999
  float mg = gPerM3 * 1000.0f;
  if (mg < 0.0f)       mg = 0.0f;
  if (mg > 255000.0f)  mg = 255000.0f;

  const uint16_t arg = (uint16_t)(mg + 0.5f);
  if (!writeCmdWithArg(SGP30_SET_ABS_HUMIDITY, arg)) return false;
  delay(10);
  return true;
}

bool Sgp30::getBaseline(uint16_t& co2Base, uint16_t& vocBase) {
  // 注意：上电后最初 12 小时不要读基线，此时算法尚未收敛
  if (!writeCmd(SGP30_GET_IAQ_BASELINE)) return false;
  delay(10);
  uint16_t w[2] = {0, 0};
  if (!readWords(w, 2)) return false;
  co2Base = w[0];
  vocBase = w[1];
  return true;
}

bool Sgp30::setBaseline(uint16_t co2Base, uint16_t vocBase) {
  // 手册要求「命令 + 参数1 + CRC + 参数2 + CRC」在同一笔 I2C 事务里发出。
  // 拆成两次 endTransmission() 会被器件当成两条独立命令丢弃。
  uint8_t frame[8];
  frame[0] = (uint8_t)(SGP30_SET_IAQ_BASELINE >> 8);
  frame[1] = (uint8_t)(SGP30_SET_IAQ_BASELINE & 0xFF);
  frame[2] = (uint8_t)(co2Base >> 8);
  frame[3] = (uint8_t)(co2Base & 0xFF);
  frame[4] = sensirionCrc8(&frame[2], 2);
  frame[5] = (uint8_t)(vocBase >> 8);
  frame[6] = (uint8_t)(vocBase & 0xFF);
  frame[7] = sensirionCrc8(&frame[5], 2);

  bus_->beginTransmission(ADDR);
  bus_->write(frame, sizeof(frame));
  if (bus_->endTransmission() != 0) return false;

  delay(10);

  // 写完后立刻读回校验：读回不一致说明器件没吃进去，不能假装成功
  uint16_t c = 0, v = 0;
  if (!getBaseline(c, v)) return false;
  return (c == co2Base) && (v == vocBase);
}

bool Sgp30::measureRaw(uint16_t& rawH2, uint16_t& rawEthanol) {
  if (!writeCmd(SGP30_MEASURE_RAW)) return false;
  delay(25);  // 原始信号模式需要 25 ms

  uint16_t w[2] = {0, 0};
  if (!readWords(w, 2)) return false;

  rawH2      = w[0];
  rawEthanol = w[1];
  return true;
}
