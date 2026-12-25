#include "history.h"

void HistoryRing::begin() {
  head_  = 0;
  count_ = 0;
}

void HistoryRing::push(const HistoryPoint& p) {
  buf_[head_] = p;
  head_ = (head_ + 1) % HISTORY_CAP;
  if (count_ < HISTORY_CAP) ++count_;
}

HistoryPoint HistoryRing::at(size_t i) const {
  if (count_ == 0) return HistoryPoint{};
  if (i >= count_) i = count_ - 1;
  const size_t start = (head_ + HISTORY_CAP - count_) % HISTORY_CAP;
  return buf_[(start + i) % HISTORY_CAP];
}

HistoryPoint HistoryRing::latest() const {
  if (count_ == 0) return HistoryPoint{};
  return buf_[(head_ + HISTORY_CAP - 1) % HISTORY_CAP];
}

String HistoryRing::toJson(size_t maxPoints) const {
  if (maxPoints == 0) maxPoints = 1;

  String out;
  out.reserve(32 + maxPoints * 88);
  out += '[';

  const size_t n = (count_ < maxPoints) ? count_ : maxPoints;
  for (size_t i = 0; i < n; ++i) {
    // 超采样时等间隔抽稀，而不是硬截断——曲线形状比点数重要
    const size_t idx = (count_ <= maxPoints) ? i : (i * count_ / maxPoints);
    const HistoryPoint& p = at(idx);

    char buf[200];
    snprintf(buf, sizeof(buf),
             "%s{\"ms\":%lu,\"tc\":%.2f,\"rh\":%.1f,\"tvoc\":%.0f,\"tvocRaw\":%.0f,"
             "\"co2\":%.0f,\"score\":%.3f,\"st\":%u,\"rl\":%u,\"bat\":%u,"
             "\"fl2\":%u,\"fanMa\":%u,\"g1\":%.1f,\"g2\":%.1f,\"g3\":%.1f}",
             (i == 0) ? "" : ",", (unsigned long)p.ms, p.tC, p.rhPct, p.tvoc,
             p.tvocRaw, p.co2Ndir, p.score, (unsigned)p.state,
             (unsigned)p.relayMask, (unsigned)p.batteryMv,
             (unsigned)p.flags2, (unsigned)p.fanCurrentMa,
             p.grainT1, p.grainT2, p.grainT3);
    out += buf;
  }

  out += ']';
  return out;
}
