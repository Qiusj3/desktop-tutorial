#pragma once
// =============================================================================
//  仓门磁开关
//
//  只做两件事：
//    1) 50 ms 去抖后给出「门开/门关」；
//    2) 开门期间以及关门后 5 分钟内给出 disturbed()，让风险引擎暂停状态迁移。
//
//  为什么需要它：一次开门换气、取粮、喷药会把 tVOC 瞬间抬起来，这和腐败
//  早期产生的气体在单点上长得几乎一样。门磁不提高传感器精度，但它提供了
//  「这个尖峰是不是人为扰动」这一维最便宜的证据。
// =============================================================================
#include <Arduino.h>

class DoorSwitch {
 public:
  void begin();
  void service(uint32_t nowMs);

  bool open() const { return open_; }
  bool disturbed(uint32_t nowMs) const;
  uint32_t openCount() const { return openCount_; }

 private:
  bool     candidate_      = false;
  bool     open_           = false;
  uint32_t candidateSince_ = 0;
  uint32_t lastActivityMs_ = 0;   // 最近一次门动作时刻（开门期间持续刷新）
  uint32_t openCount_      = 0;
};
