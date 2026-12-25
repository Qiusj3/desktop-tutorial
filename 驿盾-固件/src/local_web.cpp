#include "local_web.h"

#include <WiFi.h>
#include <esp_mac.h>

#include "config.h"

// 没上传文件系统时的兜底页面：功能少，但保证"连上就能看见东西"。
// 很多工程演示翻车就翻在"忘了 uploadfs"，这个兜底能让它至少还能跑。
const char* LocalWeb::kFallbackPage =
    "<!doctype html><meta charset=utf-8><title>驿盾</title>"
    "<style>body{background:#0d1117;color:#e6edf3;font:15px/1.6 system-ui;"
    "padding:24px;max-width:640px;margin:auto}h1{font-size:20px}"
    "pre{background:#161b22;padding:12px;border-radius:8px;overflow:auto;"
    "font-size:12px}</style>"
    "<h1>驿盾 YIDUN</h1><p>已连接。前端页面未上传，当前为基础调试模式。</p>"
    "<p>上传前端：<code>pio run -t uploadfs</code></p>"
    "<pre id=o>loading...</pre>"
    "<script>async function t(){const r=await fetch('/api/status');"
    "document.getElementById('o').textContent=JSON.stringify(await r.json(),null,2);}"
    "t();setInterval(t,3000);</script>";

bool LocalWeb::begin(const Api& api, bool startAp) {
  api_ = api;

  if (startAp) {
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    char ssid[32];
    snprintf(ssid, sizeof(ssid), "%s-%02X%02X", WIFI_AP_SSID, mac[4], mac[5]);
    apSsid_ = String(ssid);

    // AP_STA：AP 供手机直连，STA 供 ESP-NOW 使用。信道必须与 ESP-NOW 一致。
    if (!WiFi.softAP(apSsid_.c_str(), WIFI_AP_PASS, WIFI_AP_CHANNEL, 0, 4)) {
      DBG("web: softAP failed");
      return false;
    }
    apStarted_ = true;
    DBG("web: AP '%s' up, ip=%s", apSsid_.c_str(),
        WiFi.softAPIP().toString().c_str());
  }

  server_.on("/",              HTTP_GET,  [this]() { handleRoot(); });
  server_.on("/api/status",    HTTP_GET,  [this]() { handleStatus(); });
  server_.on("/api/history",   HTTP_GET,  [this]() { handleHistory(); });
  server_.on("/api/logs",      HTTP_GET,  [this]() { handleLogs(); });
  server_.on("/api/relay",     HTTP_POST, [this]() { handleRelay(); });
  server_.on("/api/relay",     HTTP_GET,  [this]() { handleRelay(); });
  server_.on("/api/calib",     HTTP_POST, [this]() { handleCalib(); });
  server_.on("/api/calib",     HTTP_GET,  [this]() { handleCalib(); });
  server_.on("/api/mute",      HTTP_POST, [this]() { handleMute(); });
  server_.on("/api/mute",      HTTP_GET,  [this]() { handleMute(); });
  server_.on("/api/logs/clear", HTTP_POST, [this]() { handleClearLogs(); });
  server_.on("/api/nodes",     HTTP_GET,  [this]() { handleNodes(); });
  server_.onNotFound([this]() { handleNotFound(); });

  server_.enableCORS(true);
  server_.begin();
  DBG("web: http server started on :80");
  return true;
}

void LocalWeb::handle() { server_.handleClient(); }

void LocalWeb::handleRoot() {
  if (LittleFS.exists("/index.html")) {
    File f = LittleFS.open("/index.html", "r");
    if (f) {
      server_.streamFile(f, "text/html; charset=utf-8");
      f.close();
      return;
    }
  }
  server_.send_P(200, "text/html; charset=utf-8", kFallbackPage);
}

void LocalWeb::handleStatus() {
  if (!api_.status) { server_.send(500, "application/json", "{\"err\":\"no api\"}"); return; }
  server_.sendHeader("Cache-Control", "no-store");
  server_.send(200, "application/json; charset=utf-8", api_.status());
}

void LocalWeb::handleHistory() {
  if (!api_.history) { server_.send(500, "application/json", "[]"); return; }
  size_t n = 240;
  if (server_.hasArg("n")) {
    const long v = server_.arg("n").toInt();
    if (v > 0) n = (size_t)v;
  }
  if (n > HISTORY_CAP) n = HISTORY_CAP;
  server_.sendHeader("Cache-Control", "no-store");
  server_.send(200, "application/json; charset=utf-8", api_.history(n));
}

void LocalWeb::handleLogs() {
  if (!api_.logs) { server_.send(500, "application/json", "[]"); return; }
  size_t n = 120;
  if (server_.hasArg("n")) {
    const long v = server_.arg("n").toInt();
    if (v > 0) n = (size_t)v;
  }
  server_.sendHeader("Cache-Control", "no-store");
  server_.send(200, "application/json; charset=utf-8", api_.logs(n));
}

void LocalWeb::handleRelay() {
  if (!api_.relay) { server_.send(500, "application/json", "{\"err\":\"no api\"}"); return; }
  long mask = 0, hold = 0;
  if (server_.hasArg("mask")) mask = server_.arg("mask").toInt();
  if (server_.hasArg("hold")) hold = server_.arg("hold").toInt();

  const bool ok = api_.relay((uint8_t)(mask & 0x03), (uint32_t)(hold > 0 ? hold : 0));
  char body[96];
  snprintf(body, sizeof(body), "{\"ok\":%s,\"mask\":%ld,\"hold\":%ld}",
           ok ? "true" : "false", mask, hold);
  server_.send(200, "application/json", body);
}

void LocalWeb::handleCalib() {
  if (!api_.recalibrate) { server_.send(500, "application/json", "{\"err\":\"no api\"}"); return; }
  const bool ok = api_.recalibrate();
  server_.send(200, "application/json", ok ? "{\"ok\":true}" : "{\"ok\":false}");
}

void LocalWeb::handleMute() {
  if (!api_.mute) { server_.send(500, "application/json", "{\"err\":\"no api\"}"); return; }
  const bool on = server_.hasArg("on") && server_.arg("on").toInt() != 0;
  api_.mute(on);
  server_.send(200, "application/json", on ? "{\"mute\":true}" : "{\"mute\":false}");
}

void LocalWeb::handleClearLogs() {
  if (!api_.clearLogs) { server_.send(500, "application/json", "{\"err\":\"no api\"}"); return; }
  const bool ok = api_.clearLogs();
  server_.send(200, "application/json", ok ? "{\"ok\":true}" : "{\"ok\":false}");
}

void LocalWeb::handleNodes() {
  if (!api_.nodes) { server_.send(500, "application/json", "[]"); return; }
  server_.sendHeader("Cache-Control", "no-store");
  server_.send(200, "application/json; charset=utf-8", api_.nodes());
}

void LocalWeb::handleNotFound() {
  server_.send(404, "application/json", "{\"err\":\"not found\"}");
}
