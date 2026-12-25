#pragma once
// =============================================================================
//  本地 Web 看板（AP 直连，不经过任何外网）
//
//  手机上连上节点自己开的热点，打开 http://192.168.4.1 就能看。
//  前端页面（data/index.html）刻意不用任何 CDN、不用任何框架：
//  离线是本项目的核心卖点，如果看板依赖 CDN，这个卖点当场就破了。
//  —— 这一条值得在答辩时专门讲，因为它体现的是"一致性"。
// =============================================================================
#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>
#include <WebServer.h>

#include <functional>

class LocalWeb {
 public:
  struct Api {
    std::function<String()>           status;
    std::function<String(size_t)>     history;
    std::function<String(size_t)>     logs;
    std::function<bool(uint8_t, uint32_t)> relay;   // (mask, holdMs)
    std::function<bool()>             recalibrate;
    std::function<void(bool)>         mute;
    std::function<bool()>             clearLogs;
    std::function<String()>           nodes;        // 网关侧多节点汇总
  };

  bool begin(const Api& api, bool startAp);
  void handle();

  String apSsid() const { return apSsid_; }
  bool   apStarted() const { return apStarted_; }

 private:
  void handleRoot();
  void handleStatus();
  void handleHistory();
  void handleLogs();
  void handleRelay();
  void handleCalib();
  void handleMute();
  void handleClearLogs();
  void handleNodes();
  void handleNotFound();

  WebServer server_{80};
  Api       api_;
  bool      apStarted_ = false;
  String    apSsid_;

  static const char* kFallbackPage;
};
