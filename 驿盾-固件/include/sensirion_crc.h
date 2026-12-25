#pragma once
// =============================================================================
//  Sensirion 传感器统一使用的 CRC-8
//
//  多项式 0x31（x^8 + x^5 + x^4 + 1），初值 0xFF，不反射，无最终异或。
//  SHT4x / SGP30 / SGP41 / SCD4x 全部使用这一套校验。
//
//  为什么自己写：这是答辩里"技能含量"最实在的一处——你能讲清为什么
//  每个数据字后面跟一个 CRC 字节、以及校验失败时该怎么处理（丢弃该次
//  采样并计入错误率，而不是把脏数据喂给模型）。
// =============================================================================
#include <Arduino.h>

static inline uint8_t sensirionCrc8(const uint8_t* data, size_t len) {
  uint8_t crc = 0xFF;
  for (size_t i = 0; i < len; ++i) {
    crc ^= data[i];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0x31) : (uint8_t)(crc << 1);
    }
  }
  return crc;
}

// 自检：Sensirion 数据手册给出的标准向量 0xBEEF → CRC 0x92
static inline bool sensirionCrcSelfTest() {
  const uint8_t v[2] = {0xBE, 0xEF};
  return sensirionCrc8(v, 2) == 0x92;
}
