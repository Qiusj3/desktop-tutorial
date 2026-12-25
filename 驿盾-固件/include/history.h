#pragma once
// =============================================================================
//  RAM 历史环形缓冲
//
//  看板上那张曲线的数据源。240 个点，60 s 一个点 → 4 小时窗口。
//  掉电即失，长期记录交给 LogStore（LittleFS）。
//  这样分层的好处：曲线刷新走 RAM（不磨损 Flash），归档走文件（断电不丢）。
// =============================================================================
#include <Arduino.h>

#include "config.h"
#include "yidun_types.h"

class HistoryRing {
 public:
  void begin();
  void push(const HistoryPoint& p);

  size_t size()  const { return count_; }
  size_t capacity() const { return HISTORY_CAP; }
  bool   empty() const { return count_ == 0; }
  HistoryPoint latest() const;
  HistoryPoint at(size_t i) const;  // 0 = 最旧

  // 生成 JSON 数组，最多 maxPoints 个点（超过则等间隔抽稀）
  String toJson(size_t maxPoints) const;

 private:
  HistoryPoint buf_[HISTORY_CAP];
  size_t head_  = 0;   // 下一个写入位置
  size_t count_ = 0;
};
