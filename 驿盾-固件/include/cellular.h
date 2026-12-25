#pragma once
// =============================================================================
//  蜂窝短信告警（增强版，Cat.1 模块，如 Air780E / EC800M）
//
//  这一块必须讲清楚边界，否则"离线"叙事会被自己的短信模块打穿：
//
//    我们依赖的是「运营商基站的可用性」，不是「互联网 + 云平台 + 账号 +
//    TLS 证书 + 服务运行」这一整条链路。前者的可用性在乡镇是 99.x%，
//    后者的综合可用性远低于此，而且每一环都需要人维护。
//
//  另外两条硬约束：
//    - 短信只在「腐败早期」发，且同一告警 30 分钟去重。否则农户会被
//      凌晨三点的短信吵醒，第二天就把模块拔了——这是真实产品的死法；
//    - 短信是 ASCII 文本。中文短信需要 UCS2 编码（长度减半且要转码），
//      本工程为了代码可读性只发 ASCII，实际部署建议改成 UCS2。
//
//  未定义 YIDUN_HAS_4G 时全部为空实现，不影响编译。
// =============================================================================
#include <Arduino.h>

class Cellular {
 public:
  bool begin();
  bool sendSms(const char* number, const char* asciiText);
  int  signalQuality();          // 0..31，99 = 未知
  bool ready() const { return ready_; }

 private:
  bool atCommand(const char* cmd, const char* expect, uint32_t timeoutMs);
  bool waitFor(const char* token, uint32_t timeoutMs);
  void drain();

  bool   ready_       = false;
  uint32_t lastSmsMs_ = 0;
};
