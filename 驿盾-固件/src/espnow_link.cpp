#include "espnow_link.h"

#include <WiFi.h>
#include <esp_idf_version.h>
#include <esp_mac.h>
#include <esp_now.h>
#include <esp_wifi.h>

#include "config.h"

EspNowLink::RecvHandler EspNowLink::recvHandler_ = nullptr;
uint32_t EspNowLink::sentCnt_ = 0;
uint32_t EspNowLink::recvCnt_ = 0;
uint32_t EspNowLink::failCnt_ = 0;

// ---------------------------------------------------------------------------
//  ESP-IDF 5.x（Arduino core 3.x）改了接收回调的签名，这里两套都兼容。
//  很多工程在这个地方编译不过，就是因为只写了其中一套。
// ---------------------------------------------------------------------------
#if ESP_IDF_VERSION_MAJOR >= 5
static void espNowRecvCb(const esp_now_recv_info_t* info, const uint8_t* data, int len) {
  EspNowLink::dispatch(info ? info->src_addr : nullptr, data, len);
}
#else
static void espNowRecvCb(const uint8_t* mac, const uint8_t* data, int len) {
  EspNowLink::dispatch(mac, data, len);
}
#endif

static void espNowSendCb(const uint8_t* mac, esp_now_send_status_t status) {
  (void)mac;
  if (status != ESP_NOW_SEND_SUCCESS) {
    EspNowLink::noteSendFailure();
  }
}

void EspNowLink::noteSendFailure() { ++failCnt_; }

void EspNowLink::ownMac(uint8_t out[6]) {
  esp_read_mac(out, ESP_MAC_WIFI_STA);
}

bool EspNowLink::ensurePeer(const uint8_t* mac) {
  if (esp_now_is_peer_exist(mac)) return true;

  esp_now_peer_info_t peer{};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = 0;
  peer.encrypt = false;
  return esp_now_add_peer(&peer) == ESP_OK;
}

bool EspNowLink::begin(uint8_t channel, bool withAp) {
  WiFi.persistent(false);
  WiFi.mode(withAp ? WIFI_AP_STA : WIFI_STA);
  WiFi.disconnect(false, false);
  delay(50);

  if (esp_now_init() != ESP_OK) {
    DBG("espnow: init failed");
    return false;
  }

  esp_now_set_pmk((const uint8_t*)ESPNOW_PMK);
  esp_now_register_recv_cb(espNowRecvCb);
  esp_now_register_send_cb(espNowSendCb);

  // 广播对端：让节点可以"不知道网关 MAC 也能上报"
  uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  esp_now_peer_info_t peer{};
  memcpy(peer.peer_addr, bcast, 6);
  peer.channel = channel;
  peer.encrypt = false;
  esp_now_add_peer(&peer);

  esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);

  uint8_t mac[6];
  ownMac(mac);
  DBG("espnow: up, ch=%u, mac=%02X:%02X:%02X:%02X:%02X:%02X",
      channel, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return true;
}

bool EspNowLink::sendTo(const uint8_t* mac, const YidunPacket& pkt) {
  if (!ensurePeer(mac)) {
    ++failCnt_;
    return false;
  }
  const esp_err_t e = esp_now_send(mac, (const uint8_t*)&pkt, sizeof(pkt));
  if (e != ESP_OK) {
    ++failCnt_;
    DBG("espnow: send err=%d", (int)e);
    return false;
  }
  ++sentCnt_;
  return true;
}

bool EspNowLink::broadcast(const YidunPacket& pkt) {
  const uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  return sendTo(bcast, pkt);
}

void EspNowLink::dispatch(const uint8_t* mac, const uint8_t* data, int len) {
  if (data == nullptr || len != (int)sizeof(YidunPacket)) return;

  YidunPacket pkt;
  memcpy(&pkt, data, sizeof(pkt));

  // 简单但必要的防御：magic + 版本，挡住同信道上的其它 ESP-NOW 业务
  if (pkt.magic != YIDUN_MAGIC || pkt.version != YIDUN_PROTO_VER) return;
  if (pkt.nodeId == 0 || pkt.nodeId > 32) return;

  ++recvCnt_;
  if (recvHandler_ != nullptr) recvHandler_(mac, pkt);
}
