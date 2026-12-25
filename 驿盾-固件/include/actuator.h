#pragma once
// =============================================================================
//  执行器控制 —— 感知之后的"动作"
//
//  这个模块是本项目区别于绝大多数监测类作品的物理闭环：
//  判定为风险后，节点自己驱动通风/除湿，不等云端、不等人。
//
//  但它必须有限制，否则一个实习级实现三天就能把风扇烧了、把电池耗干。
//  所以这里有三层保护：
//
//    1) 临界态用「5 分钟开 / 5 分钟停」的间歇通风，不是一直开
//       —— 空气交换本身需要时间，连续吹反而让湿度计读数一直偏低，
//          同时省电、降噪、延长风扇寿命。
//    2) 连续运行超过 45 分钟 → 联锁断电，强制冷却 10 分钟
//    3) 告警态持续干预超过 2 小时且风险分没降下来 → 判定"干预无效"，
//       升级为人工介入信号
//
//  第 3 条是很多方案想不到的：通风无效往往说明「目标已经坏了」或者
//  「环境失控不是通风能解决的」，这时候继续吹风只是浪费电。
//  把这个判断做出来，系统才像一个有经验的人，而不是一个温度开关。
// =============================================================================
#include <Arduino.h>

#include "yidun_types.h"

class Actuator {
 public:
  void begin();
  void service(uint32_t nowMs, RiskState state, float score,
               bool fanSenseValid, bool fanFlowing);

  void setFan(bool on);
  void setDehum(bool on);

  bool    fanOn()   const { return fanOn_; }
  bool    dehumOn() const { return dehumOn_; }
  uint8_t mask()    const { return (uint8_t)((fanOn_ ? RELAY_FAN : 0) | (dehumOn_ ? RELAY_DEHUM : 0)); }

  bool interlockTripped() const { return interlock_; }
  bool interventionIneffective() const { return ineffective_; }
  // 已命令风机开、电流反馈也有，但持续读不到有效电流
  bool fanFault() const { return fanFault_; }

  // 手动覆盖（演示与运维用）：holdMs = 0 表示取消覆盖
  void manualOverride(uint8_t relayMask, uint32_t nowMs, uint32_t holdMs);
  bool manualActive(uint32_t nowMs) const;

 private:
  void applyOutputs();
  void updateFanFeedback(uint32_t nowMs, bool senseValid, bool flowing);

  bool     fanOn_    = false;
  bool     dehumOn_  = false;
  bool     interlock_ = false;
  bool     ineffective_ = false;
  bool     fanFault_ = false;

  uint32_t fanOnSince_    = 0;
  uint32_t fanOffSince_   = 0;
  uint32_t interlockUntil_ = 0;
  uint32_t alertEnterMs_  = 0;
  float    alertEnterScore_ = 0.0f;

  bool     prevFan_ = false;
  uint32_t lastBurstSwapMs_ = 0;

  // 手动覆盖
  bool     manual_ = false;
  uint8_t  manualMask_ = 0;
  uint32_t manualUntil_ = 0;
};
