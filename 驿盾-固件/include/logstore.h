#pragma once
// =============================================================================
//  本地日志存储（LittleFS，双文件轮转）
//
//  这是「离线」两个字最实在的证据：数据存在设备自己的 Flash 里，
//  断电不丢，不需要任何网络。演示时最有说服力的一幕是——拔掉网关电源，
//  再上电，用手机连上看板，昨天的告警记录还在，时间戳连续。
//
//  设计取舍：
//    - 不做真正的环形文件（要维护读写指针，掉电有风险），
//      改成「active + old 两个文件轮转」，逻辑简单、掉电安全；
//    - 单文件上限 96 KB（约 500 条），两份合计约 1000 条 ≈ 17 小时；
//    - 更长的归档交给网关侧的 USB 导出或可选的云端摘要，
//      不在嵌入式端做数据库——那是过度设计。
// =============================================================================
#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>

#include "yidun_types.h"

class LogStore {
 public:
  bool begin();

  bool append(const YidunPacket& p);
  bool appendRaw(const char* tag, const char* json);

  // 返回 [{...},{...}]，最多 maxEntries 条，按时间正序
  String readRecent(size_t maxEntries);

  bool   clear();
  size_t bytesUsed();
  bool   healthy() const { return mounted_; }

 private:
  bool  mounted_ = false;
  void  rotateIfNeeded();
  static void collect(File& f, String* ring, size_t cap, size_t& n, size_t& nextIdx);
};
