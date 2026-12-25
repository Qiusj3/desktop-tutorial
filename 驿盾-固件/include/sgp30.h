#pragma once
// =============================================================================
//  SGP30 —— 多像素 MOX 气体传感器（I2C 0x58）
//
//  它给出两个量：
//    tVOC  —— 总挥发性有机物，ppb，乙醇等效标定
//    CO2eq —— 等效 CO2 估算值，ppm
//
//  ⚠ 三个必须写在答辩材料里的诚实边界：
//
//   1) CO2eq 不是 CO2。它是由 tVOC 换算出来的空气质量指标，不能当二氧化碳
//      读数用。真实 CO2 需要 NDIR（SCD41），本工程把它列为增强版。
//      把 CO2eq 当 CO2 报，是这类项目最容易被一枪打穿的硬伤。
//
//   2) 它测的是「总 VOC」，无法区分腐败气体与环境挥发物。所以本工程
//      不用绝对值做判据，只用「相对基线的比值」和「趋势斜率」，并配合
//      SHT41 做片上湿度补偿。详见 risk_engine.cpp 的注释。
//
//   3) IAQ 算法要求 1 Hz 连续采样，且每次上电后需要约 15 s 预热。
//      因此本驱动不提供「测一次就断电」的用法——那样每次都要重新预热，
//      读数永远不可比。电池工况请改用 SGPC3（同命令族，低功耗模式
//      ~1.5 mA），见 README「功耗与选型」。
// =============================================================================
#include <Arduino.h>
#include <Wire.h>

class Sgp30 {
 public:
  static constexpr uint8_t ADDR = 0x58;

  bool begin(TwoWire& bus);

  // 必须在 begin() 之后、第一次合理读数之前调用；内部延时 15 ms。
  // 上电后还需要约 15 s 的预热，调用方负责丢弃这段数据。
  bool initAirQuality();

  // 执行一次 1 Hz 采样。返回 false 表示 I2C 或 CRC 失败。
  bool measure();

  // 片上湿度补偿：传绝对湿度，单位 g/m³（内部转为 mg/m³）。
  // 这是本项目「多传感融合」的核心动作——用 SHT41 治好 MOX 的湿度交叉敏感。
  bool setAbsoluteHumidity(float gPerM3);

  // 基线持久化：断电前读出存 NVS，上电后写回，避免每次都从头收敛。
  bool getBaseline(uint16_t& co2Base, uint16_t& vocBase);
  bool setBaseline(uint16_t co2Base, uint16_t vocBase);

  // 原始信号（H2 / 乙醇），调试与科研用
  bool measureRaw(uint16_t& rawH2, uint16_t& rawEthanol);

  // 特征集版本号：SGP30 返回 0x0022，SGPC3 返回 0x0020。用来自动识别换型。
  bool getFeatureSetVersion(uint16_t& ver);

  uint16_t tvoc()  const { return tvoc_; }
  uint16_t co2eq() const { return co2eq_; }
  bool     ok()    const { return ok_; }
  uint32_t errorCount() const { return errCount_; }

 private:
  bool writeCmd(uint16_t cmd);
  bool writeCmdWithArg(uint16_t cmd, uint16_t arg);
  bool readWords(uint16_t* out, uint8_t count);

  TwoWire* bus_      = nullptr;
  bool     ok_       = false;
  uint16_t tvoc_     = 0;
  uint16_t co2eq_    = 0;
  uint32_t errCount_ = 0;
};
