#pragma once
// =============================================================================
//  本地声光告警 —— 真正「零网络」的那条路径
//
//  为什么必须做这一块：整个方案的"离线"叙事在短信这一步会破功
//  （短信仍然依赖蜂窝网）。有了板载 RGB + 蜂鸣器 + 库房门上的小屏，
//  「告警」才真正不依赖任何电子通道——路过的人能看见。
//
//  答辩时的说法：
//    「我们的告警有三条腿：本地声光、库房门屏、可选短信。
//      撤掉其中任意两条，剩下那一条仍然能让人知道该去看一眼。」
//
//  这一段也是现场演示最容易出彩的 30 秒：拔掉网关电源，红灯照闪。
// =============================================================================
#include <Arduino.h>

#include "yidun_types.h"

class AlertIndicator {
 public:
  void begin();
  void service(uint32_t nowMs, RiskState state, bool mute);

  void setMute(bool mute) { muted_ = mute; }
  bool muted() const { return muted_; }

 private:
  void  setRgb(uint8_t r, uint8_t g, uint8_t b);
  void  serviceBuzzer(uint32_t nowMs, RiskState state);

  bool     muted_     = false;
  uint32_t lastTxMs_  = 0;
  bool     buzzerOn_  = false;
  uint32_t buzzerSwapMs_ = 0;
};
