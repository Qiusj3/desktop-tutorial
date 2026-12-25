#include "cellular.h"

#include "config.h"

#ifdef YIDUN_HAS_4G

bool Cellular::waitFor(const char* token, uint32_t timeoutMs) {
  const uint32_t t0 = millis();
  String buf;
  buf.reserve(64);
  while (millis() - t0 < timeoutMs) {
    while (Serial1.available()) {
      const char c = (char)Serial1.read();
      buf += c;
      if (buf.indexOf(token) >= 0) return true;
      if (buf.length() > 256) buf.remove(0, 128);
    }
    delay(5);
  }
  return false;
}

void Cellular::drain() {
  while (Serial1.available()) (void)Serial1.read();
}

bool Cellular::atCommand(const char* cmd, const char* expect, uint32_t timeoutMs) {
  drain();
  Serial1.print(cmd);
  Serial1.print("\r\n");
  return waitFor(expect, timeoutMs);
}

bool Cellular::begin() {
  Serial1.begin(GSM_BAUD, SERIAL_8N1, PIN_GSM_RX, PIN_GSM_TX);
  delay(500);

  // 模块上电可能要十几秒，轮询 AT 直到应答
  for (int i = 0; i < 20; ++i) {
    if (atCommand("AT", "OK", 500)) {
      ready_ = true;
      break;
    }
    delay(1000);
  }
  if (!ready_) {
    DBG("cellular: no response");
    return false;
  }

  atCommand("ATE0", "OK", 500);            // 关回显
  atCommand("AT+CMGF=1", "OK", 1000);      // 文本模式
  atCommand("AT+CSCS=\"GSM\"", "OK", 1000);
  DBG("cellular: ready, csq=%d", signalQuality());
  return true;
}

int Cellular::signalQuality() {
  if (!ready_) return 99;
  drain();
  Serial1.print("AT+CSQ\r\n");
  const uint32_t t0 = millis();
  String buf;
  while (millis() - t0 < 1000) {
    while (Serial1.available()) buf += (char)Serial1.read();
    const int idx = buf.indexOf("+CSQ:");
    if (idx >= 0) {
      const int comma = buf.indexOf(',', idx);
      if (comma > idx) return buf.substring(idx + 5, comma).toInt();
    }
    delay(10);
  }
  return 99;
}

bool Cellular::sendSms(const char* number, const char* asciiText) {
  if (!ready_ || number == nullptr || number[0] == '\0') return false;

  // 去重：同一类告警 30 分钟内只发一条
  if (lastSmsMs_ != 0 && (millis() - lastSmsMs_) < GSM_SMS_MIN_INTERVAL) {
    DBG("cellular: sms suppressed by rate limit");
    return false;
  }

  char cmd[48];
  snprintf(cmd, sizeof(cmd), "AT+CMGS=\"%s\"", number);

  drain();
  Serial1.print(cmd);
  Serial1.print("\r\n");

  if (!waitFor(">", 3000)) {
    DBG("cellular: no '>' prompt");
    return false;
  }

  Serial1.print(asciiText);
  Serial1.write(0x1A);  // Ctrl-Z 发送

  const bool ok = waitFor("+CMGS:", 15000) || waitFor("OK", 2000);
  lastSmsMs_ = millis();
  DBG("cellular: sms %s", ok ? "sent" : "failed");
  return ok;
}

#else  // 未启用

bool Cellular::begin() { return false; }
bool Cellular::sendSms(const char*, const char*) { return false; }
int  Cellular::signalQuality() { return 99; }

#endif
