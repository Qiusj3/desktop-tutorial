#include "logstore.h"

#include <math.h>

#include "config.h"

static const char* kActiveFile = "/logs.jsonl";
static const char* kOldFile    = "/logs.old.jsonl";

bool LogStore::begin() {
  mounted_ = LittleFS.begin(true);
  if (!mounted_) {
    DBG("log: LittleFS mount failed");
  } else {
    DBG("log: mounted, used=%u bytes", (unsigned)LittleFS.usedBytes());
  }
  return mounted_;
}

size_t LogStore::bytesUsed() {
  if (!mounted_) return 0;
  size_t n = 0;
  File f = LittleFS.open(kActiveFile, FILE_READ);
  if (f) { n += f.size(); f.close(); }
  f = LittleFS.open(kOldFile, FILE_READ);
  if (f) { n += f.size(); f.close(); }
  return n;
}

void LogStore::rotateIfNeeded() {
  File f = LittleFS.open(kActiveFile, FILE_READ);
  if (!f) return;
  const size_t sz = f.size();
  f.close();

  if (sz < LOG_MAX_BYTES) return;

  if (LittleFS.exists(kOldFile)) LittleFS.remove(kOldFile);
  LittleFS.rename(kActiveFile, kOldFile);
  DBG("log: rotated at %u bytes", (unsigned)sz);
}

bool LogStore::append(const YidunPacket& p) {
  if (!mounted_) return false;

  char line[448];
  snprintf(line, sizeof(line),
           "{\"ts\":%lu,\"node\":%u,\"seq\":%u,\"st\":%u,\"sc\":%.3f,"
           "\"tc\":%.2f,\"rh\":%.1f,\"ah\":%.2f,\"tvoc\":%.0f,\"tvocRaw\":%.0f,"
           "\"co2eq\":%.0f,\"co2\":%.0f,\"slope\":%.2f,\"rl\":%u,\"fl\":%u,"
           "\"bat\":%u,\"fl2\":%u,\"fanMa\":%u,\"door\":%d,"
           "\"g1\":%.1f,\"g2\":%.1f,\"g3\":%.1f}",
           (unsigned long)(millis() / 1000UL), (unsigned)p.nodeId,
           (unsigned)p.seq, (unsigned)p.state, p.score, p.tC, p.rhPct,
           p.ahGm3, p.tvocComp, p.tvocRaw, p.co2eq, p.co2Ndir,
           p.slopePpbPerMin, (unsigned)p.relayMask, (unsigned)p.flags,
           (unsigned)p.batteryMv, (unsigned)p.flags2, (unsigned)p.fanCurrentMa,
           (p.flags2 & FLAG2_DOOR_OPEN) ? 1 : 0,
           p.grainT1, p.grainT2, p.grainT3);

  return appendRaw("sample", line);
}

bool LogStore::appendRaw(const char* tag, const char* json) {
  if (!mounted_) return false;
  (void)tag;

  rotateIfNeeded();

  File f = LittleFS.open(kActiveFile, FILE_APPEND);
  if (!f) {
    DBG("log: open for append failed");
    return false;
  }
  f.print(json);
  f.print('\n');
  f.close();
  return true;
}

// 从文件里逐行读取，只保留最后 cap 行（用固定槽位轮转，避免动态增长）
void LogStore::collect(File& f, String* ring, size_t cap, size_t& n, size_t& nextIdx) {
  String line;
  while (f.available()) {
    line = f.readStringUntil('\n');
    line.trim();
    if (line.length() < 4) continue;
    ring[nextIdx] = line;
    nextIdx = (nextIdx + 1) % cap;
    if (n < cap) ++n;
  }
}

String LogStore::readRecent(size_t maxEntries) {
  if (!mounted_ || maxEntries == 0) return "[]";
  if (maxEntries > 400) maxEntries = 400;

  static String ring[400];
  size_t n = 0, nextIdx = 0;

  File oldF = LittleFS.open(kOldFile, FILE_READ);
  if (oldF) {
    collect(oldF, ring, maxEntries, n, nextIdx);
    oldF.close();
  }

  File actF = LittleFS.open(kActiveFile, FILE_READ);
  if (actF) {
    collect(actF, ring, maxEntries, n, nextIdx);
    actF.close();
  }

  if (n == 0) return "[]";

  String out;
  out.reserve(n * 220 + 8);
  out += '[';

  const size_t start = (n < maxEntries) ? 0 : nextIdx;
  for (size_t i = 0; i < n; ++i) {
    const size_t idx = (start + i) % maxEntries;
    if (i) out += ',';
    out += ring[idx];
  }
  out += ']';
  return out;
}

bool LogStore::clear() {
  if (!mounted_) return false;
  if (LittleFS.exists(kActiveFile)) LittleFS.remove(kActiveFile);
  if (LittleFS.exists(kOldFile))    LittleFS.remove(kOldFile);
  DBG("log: cleared");
  return true;
}
