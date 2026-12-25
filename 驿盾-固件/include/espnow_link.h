#pragma once
// =============================================================================
//  ESP-NOW 组网
//
//  为什么用 ESP-NOW 而不是 WiFi + MQTT：
//    - 不需要路由器。乡村库房没有 AP，这是硬约束；
//    - 连接建立只要几十毫秒，没有 TCP 握手，节点可以"醒—发—睡"；
//    - 单包开销极小（v1.1 起含现场升级件，单包 65 字节）。
//
//  必须诚实说明的三个限制（写进答辩材料，主动降指标比被问出来强）：
//    1) 2.4 GHz，穿两道砖墙 + 堆满粮袋后衰减很大。"百米"是空旷视距数据，
//       库内隔间需要网关中继；
//    2) 需要同信道。本工程把 AP 与 ESP-NOW 统一到 WIFI_AP_CHANNEL；
//    3) 深度睡眠时射频断电，收不到下行。所以：
//         节点 = 只发不收（周期上报），判定与执行全自主；
//         网关 = 常供电，负责汇聚与转发。
//       这不是缺陷，是架构取舍——网关挂了不影响节点判定。
// =============================================================================
#include <Arduino.h>

#include "yidun_types.h"

class EspNowLink {
 public:
  using RecvHandler = void (*)(const uint8_t* mac, const YidunPacket& pkt);

  // withAp = true 时进入 AP+STA 共存模式（网关需要同时开 Web 看板）
  bool begin(uint8_t channel, bool withAp);

  void onReceive(RecvHandler h) { recvHandler_ = h; }

  bool sendTo(const uint8_t* mac, const YidunPacket& pkt);
  bool broadcast(const YidunPacket& pkt);

  static void ownMac(uint8_t out[6]);

  uint32_t sentCount() const { return sentCnt_; }
  uint32_t recvCount() const { return recvCnt_; }
  uint32_t failCount() const { return failCnt_; }

  // 由 C 风格回调调用
  static void dispatch(const uint8_t* mac, const uint8_t* data, int len);

  // 发送失败计数（C 回调里没有 this 指针，用静态入口）
  static void noteSendFailure();

 private:
  bool ensurePeer(const uint8_t* mac);

  static RecvHandler recvHandler_;
  static uint32_t    sentCnt_;
  static uint32_t    recvCnt_;
  static uint32_t    failCnt_;
};
