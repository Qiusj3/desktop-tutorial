#pragma once
// =============================================================================
//  驿盾 YIDUN — 共享数据类型
//  节点与网关共用这一份定义，保证 ESP-NOW 两端结构体严格一致。
// =============================================================================
#include <Arduino.h>

// ---------------------------------------------------------------------------
//  风险状态
// ---------------------------------------------------------------------------
enum RiskState : uint8_t {
  RISK_NORMAL       = 0,   // 正常：绿灯呼吸
  RISK_CRITICAL     = 1,   // 临界：黄灯慢闪，间歇通风
  RISK_ALERT        = 2,   // 腐败早期：红灯快闪 + 蜂鸣 + 持续通风除湿
  RISK_CALIBRATING  = 3,   // 基线标定中（启动后约 2 小时）
  RISK_SENSOR_FAULT = 4,   // 传感器失效
};

inline const char* riskStateName(uint8_t s) {
  switch (s) {
    case RISK_NORMAL:       return "normal";
    case RISK_CRITICAL:     return "critical";
    case RISK_ALERT:        return "alert";
    case RISK_CALIBRATING:  return "calibrating";
    case RISK_SENSOR_FAULT: return "fault";
    default:                return "unknown";
  }
}

// ---------------------------------------------------------------------------
//  packet.flags 位定义
// ---------------------------------------------------------------------------
enum PacketFlag : uint8_t {
  FLAG_SENSOR_FAULT   = 1 << 0,  // 至少一路传感器校验失败
  FLAG_BASELINE_STALE = 1 << 1,  // 基线过旧（>7 天未更新）
  FLAG_INTERLOCK      = 1 << 2,  // 执行器联锁已动作（限时/限次）
  FLAG_INEFFECTIVE    = 1 << 3,  // 已干预 2 小时仍无改善，需人工介入
  FLAG_NDIR_PRESENT   = 1 << 4,  // 本节点带 SCD41
  FLAG_LOW_BATTERY    = 1 << 5,  // 电池电压偏低
  FLAG_RULE_OVERRIDE  = 1 << 6,  // 本次判定由规则兜底覆盖了模型输出
};

// ---------------------------------------------------------------------------
//  packet.flags2 位定义：现场升级件（门磁 / 电流 / 粮堆温度）
// ---------------------------------------------------------------------------
enum PacketFlag2 : uint8_t {
  FLAG2_DOOR_OPEN        = 1 << 0,  // 仓门当前打开
  FLAG2_DOOR_DISTURB     = 1 << 1,  // 处于开门扰动窗口（含关门后 5 分钟）
  FLAG2_FAN_SENSE_PRESENT = 1 << 2, // INA219 已探测到
  FLAG2_FAN_CURRENT_VALID = 1 << 3, // 本帧风机电流读数有效
  FLAG2_FAN_NO_CURRENT   = 1 << 4,  // 已命令风机开，但持续无电流
  FLAG2_GRAIN1_VALID     = 1 << 5,  // 粮堆温度探头 1 有效
  FLAG2_GRAIN2_VALID     = 1 << 6,  // 粮堆温度探头 2 有效
  FLAG2_GRAIN3_VALID     = 1 << 7,  // 粮堆温度探头 3 有效
};

// ---------------------------------------------------------------------------
//  继电器位
// ---------------------------------------------------------------------------
enum RelayBit : uint8_t {
  RELAY_FAN   = 1 << 0,
  RELAY_DEHUM = 1 << 1,
};

// ---------------------------------------------------------------------------
//  ESP-NOW 报文
//
//  尺寸核对：4×uint8 + uint16 + uint32 = 10；9×float = 36；+uint16 = 48；
//            +2×uint8 = 50；现场升级件 fanCurrentMa(2) + 3×grainT(12) +
//            flags2(1) = 65 字节。ESP-NOW 单包上限 250 字节，余量充足。
// ---------------------------------------------------------------------------
#define YIDUN_MAGIC       0xE1
#define YIDUN_PROTO_VER   2

#pragma pack(push, 1)
struct YidunPacket {
  uint8_t  magic;            // 固定 0xE1，用于丢包甄别
  uint8_t  version;          // 协议版本
  uint8_t  nodeId;           // 1..32
  uint8_t  state;            // RiskState
  uint16_t seq;              // 递增序号，网关据此算丢包率
  uint32_t uptimeS;          // 节点开机秒数
  float    tC;               // 温度 ℃
  float    rhPct;            // 相对湿度 %
  float    ahGm3;            // 绝对湿度 g/m³（SGP30 片上补偿的输入）
  float    tvocRaw;          // 原始 tVOC ppb
  float    tvocComp;         // 湿度补偿后 tVOC ppb
  float    co2eq;            // SGP30 的 CO2 等效 ppm（注意：不是真 CO2）
  float    co2Ndir;          // SCD41 真 CO2 ppm（无则为 0）
  float    score;            // 风险分 0..1
  float    slopePpbPerMin;   // tVOC 趋势斜率
  uint16_t batteryMv;
  uint8_t  relayMask;        // 当前继电器状态
  uint8_t  flags;            // PacketFlag 位或
  uint16_t fanCurrentMa;     // 风机电流 mA（无效时为 0）
  float    grainT1;          // 粮堆温度探头 1（浅层）℃
  float    grainT2;          // 粮堆温度探头 2（中层）℃
  float    grainT3;          // 粮堆温度探头 3（深层）℃
  uint8_t  flags2;           // PacketFlag2 位或
};
#pragma pack(pop)

static_assert(sizeof(YidunPacket) == 65,
              "YIDUN-P2 field layout changed; bump YIDUN_PROTO_VER and update both ends");
static_assert(sizeof(YidunPacket) <= 240,
              "ESP-NOW payload must stay under 250 bytes");

// ---------------------------------------------------------------------------
//  RAM 历史点（本地看板画曲线用，不参与通信）
// ---------------------------------------------------------------------------
struct HistoryPoint {
  uint32_t ms;          // millis()
  float    tC;
  float    rhPct;
  float    tvoc;        // 补偿后
  float    tvocRaw;     // 未补偿（对照，用于展示湿度伪影）
  float    co2Ndir;
  float    score;
  uint8_t  state;
  uint8_t  relayMask;
  uint16_t batteryMv;
  uint16_t fanCurrentMa;
  float    grainT1;
  float    grainT2;
  float    grainT3;
  uint8_t  flags2;
};

// 便捷构造：从报文生成历史点
inline HistoryPoint historyFromPacket(const YidunPacket& p, uint32_t nowMs) {
  HistoryPoint h;
  h.ms        = nowMs;
  h.tC        = p.tC;
  h.rhPct     = p.rhPct;
  h.tvoc      = p.tvocComp;
  h.tvocRaw   = p.tvocRaw;
  h.co2Ndir   = p.co2Ndir;
  h.score     = p.score;
  h.state     = p.state;
  h.relayMask = p.relayMask;
  h.batteryMv = p.batteryMv;
  h.fanCurrentMa = p.fanCurrentMa;
  h.grainT1   = p.grainT1;
  h.grainT2   = p.grainT2;
  h.grainT3   = p.grainT3;
  h.flags2    = p.flags2;
  return h;
}
