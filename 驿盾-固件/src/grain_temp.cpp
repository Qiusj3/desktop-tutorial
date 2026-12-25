#include "grain_temp.h"

#include <math.h>

// ---------------------------------------------------------------------------
//  单总线时序（DS18B20）
//
//  只做两件事：复位/存在检测，以及读 9 字节 scratchpad。
//  CRC 失败时这一路本周期标记无效，下个周期再读；不拿脏数据进判定。
// ---------------------------------------------------------------------------
void Ds18b20::begin(uint8_t pin) {
  pin_ = pin;
  pinMode(pin_, INPUT_PULLUP);
}

bool Ds18b20::reset() {
  pinMode(pin_, OUTPUT);
  digitalWrite(pin_, LOW);
  delayMicroseconds(480);
  pinMode(pin_, INPUT_PULLUP);
  delayMicroseconds(70);
  const bool present = (digitalRead(pin_) == LOW);
  delayMicroseconds(410);
  return present;
}

void Ds18b20::writeBit(uint8_t value) {
  if (value) {
    pinMode(pin_, OUTPUT);
    digitalWrite(pin_, LOW);
    delayMicroseconds(2);
    pinMode(pin_, INPUT_PULLUP);
    delayMicroseconds(60);
  } else {
    pinMode(pin_, OUTPUT);
    digitalWrite(pin_, LOW);
    delayMicroseconds(60);
    pinMode(pin_, INPUT_PULLUP);
    delayMicroseconds(2);
  }
}

uint8_t Ds18b20::readBit() {
  pinMode(pin_, OUTPUT);
  digitalWrite(pin_, LOW);
  delayMicroseconds(2);
  pinMode(pin_, INPUT_PULLUP);
  delayMicroseconds(9);
  const uint8_t bit = (digitalRead(pin_) == HIGH) ? 1 : 0;
  delayMicroseconds(55);
  return bit;
}

void Ds18b20::writeByte(uint8_t value) {
  for (uint8_t i = 0; i < 8; ++i) {
    writeBit((uint8_t)(value & 0x01));
    value >>= 1;
  }
}

uint8_t Ds18b20::readByte() {
  uint8_t value = 0;
  for (uint8_t i = 0; i < 8; ++i) {
    if (readBit()) value |= (uint8_t)(1 << i);
  }
  return value;
}

bool Ds18b20::startConversion() {
  if (!reset()) return false;
  writeByte(0xCC);   // Skip ROM：总线上只有一个器件
  writeByte(0x44);   // Convert T
  return true;
}

bool Ds18b20::readC(float& outC) {
  if (!reset()) return false;
  writeByte(0xCC);
  writeByte(0xBE);   // Read Scratchpad

  uint8_t data[9];
  for (uint8_t i = 0; i < 9; ++i) data[i] = readByte();

  if (crc8(data, 8) != data[8]) return false;

  const int16_t raw = (int16_t)(((uint16_t)data[1] << 8) | data[0]);
  const float c = (float)raw * 0.0625f;

  // 0x0550 是上电默认 85 ℃，也顺便挡掉明显越界的线缆读数。
  if (!isnan(c) && c > GRAIN_TEMP_MAX_C) return false;
  if (!isnan(c) && c < GRAIN_TEMP_MIN_C) return false;
  outC = c;
  return true;
}

uint8_t Ds18b20::crc8(const uint8_t* data, uint8_t len) {
  uint8_t crc = 0;
  for (uint8_t i = 0; i < len; ++i) {
    uint8_t b = data[i];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      const uint8_t mix = (uint8_t)((crc ^ b) & 0x01);
      crc >>= 1;
      if (mix) crc ^= 0x8C;   // Dallas/Maxim 反射多项式 x^8+x^5+x^4+1
      b >>= 1;
    }
  }
  return crc;
}

// ---------------------------------------------------------------------------
//  三路轮询
// ---------------------------------------------------------------------------
void GrainTemp::begin() {
  static const uint8_t kPins[GRAIN_TEMP_COUNT] = {
      PIN_GRAIN_TEMP_1, PIN_GRAIN_TEMP_2, PIN_GRAIN_TEMP_3};
  for (uint8_t i = 0; i < GRAIN_TEMP_COUNT; ++i) {
    probes_[i].begin(kPins[i]);
    temp_[i] = 0.0f;
    valid_[i] = false;
  }
  converting_ = false;
  lastStartMs_ = 0;
  convertDoneMs_ = 0;
  DBG("grain: %u probe(s) on pins %d/%d/%d", (unsigned)GRAIN_TEMP_COUNT,
      PIN_GRAIN_TEMP_1, PIN_GRAIN_TEMP_2, PIN_GRAIN_TEMP_3);
}

bool GrainTemp::valid(uint8_t index) const {
  return index < GRAIN_TEMP_COUNT && valid_[index];
}

float GrainTemp::tempC(uint8_t index) const {
  return index < GRAIN_TEMP_COUNT ? temp_[index] : 0.0f;
}

uint8_t GrainTemp::validMask() const {
  uint8_t mask = 0;
  for (uint8_t i = 0; i < GRAIN_TEMP_COUNT; ++i) {
    if (valid_[i]) mask |= (uint8_t)(1 << i);
  }
  return mask;
}

void GrainTemp::service(uint32_t nowMs) {
  if (!converting_) {
    if (lastStartMs_ == 0 || (nowMs - lastStartMs_) >= GRAIN_TEMP_PERIOD_MS) {
      bool any = false;
      for (uint8_t i = 0; i < GRAIN_TEMP_COUNT; ++i) {
        if (probes_[i].startConversion()) any = true;
      }
      lastStartMs_ = nowMs;
      if (!any) {
        for (uint8_t i = 0; i < GRAIN_TEMP_COUNT; ++i) valid_[i] = false;
        return;
      }
      converting_ = true;
      convertDoneMs_ = nowMs + GRAIN_TEMP_CONVERT_MS;
    }
    return;
  }

  if ((int32_t)(nowMs - convertDoneMs_) < 0) return;

  for (uint8_t i = 0; i < GRAIN_TEMP_COUNT; ++i) {
    float c = 0.0f;
    if (probes_[i].readC(c)) {
      temp_[i] = c;
      valid_[i] = true;
    } else {
      valid_[i] = false;
    }
  }
  converting_ = false;
}
