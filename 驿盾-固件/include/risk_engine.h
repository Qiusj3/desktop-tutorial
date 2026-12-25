#pragma once
// =============================================================================
//  驿盾 YIDUN — 风险判定引擎（边缘侧的"判断"环节）
//
//  这个模块存在的理由是回答一个问题：
//    「你凭什么用一个几十块钱的 MOX 传感器判断腐败？」
//
//  答案是：不判断"腐败"，判断"偏离"。具体做了四件事：
//
//   ① 基线自校准
//      每个仓储空间的空气背景都不同（粮食本身、编织袋、灰尘、隔壁房间）。
//      节点上电后用约 2 小时建立该仓库自己的 tVOC 基线，取 25 分位数作为
//      "干净空气"参考。因此判据是「相对自身基线的比值」，不是绝对 ppb。
//      → 这同时解决了跨场景泛化问题，也是不需要腐败标注数据的原因。
//
//   ② 湿度交叉敏感补偿
//      MOX 传感器对湿度极其敏感，这是最大的单一干扰源。用 SHT41 算绝对
//      湿度写入 SGP30 做片上补偿，并且把补偿前后的两条曲线都送到看板上。
//
//   ③ 只看趋势，不看瞬时值
//      判定用的是 1 小时窗口内的回归斜率（ppb/min）和相对基线比值。
//      瞬时值会被一次开门、一次喷洒消毒液带偏，趋势不会。
//
//   ④ 双保险：模型 + 规则
//      内置 logistic 评分可被 NVS 里更新的权重覆盖，也可被 TFLite Micro
//      模型整体替换（见 model_hook.h）。但无论模型输出什么，下面三条规则
//      永远有否决权：湿度 ≥88% 连续 3 次、高温高湿组合。这叫冗余设计，
//      不是模型不自信。
// =============================================================================
#include <Arduino.h>
#include <Preferences.h>

#include "yidun_types.h"

// ---------------------------------------------------------------------------
//  评分权重
//
//  z = b0 + wVoc*log2(tvocNorm) + wSlope*slopeNorm + wRh*rhExcess
//         + wDew*dewTerm + wCo2*co2Delta
//  score = sigmoid(z)
//
//  这六个数是「模型」。它们可以用 tools/train_risk_model.py 在你的实测
//  数据上重新拟合，然后通过串口/Web 写进 NVS，无需重新烧固件。
//  —— 这就是"边缘侧可更新模型"的具体含义，也是答辩里能讲清的一句话。
// ---------------------------------------------------------------------------
struct RiskWeights {
  float b0;      // 截距
  float wVoc;    // 相对基线倍数（对数域）
  float wSlope;  // 趋势斜率（每小时相对变化）
  float wRh;     // 湿度过量
  float wDew;    // 结露裕度不足
  float wCo2;    // 真 CO2 增量（每 800 ppm 计 1）
};

struct RiskFeatures {
  float tvocNorm;   // 当前 tVOC / 基线
  float slopeNorm;  // 斜率折算成"每小时相对基线变化倍数"
  float rhExcess;   // 0..1，RH 从 70% 到 100% 的归一化超出量
  float dewGap;     // ℃，气温减露点
  float co2Delta;   // ppm，相对 CO2 基线的增量
};

struct RiskInputs {
  float    tC;
  float    rhPct;
  float    ahGm3;
  float    tvocComp;   // 已做湿度补偿的 tVOC
  float    co2eq;
  bool     ndirValid;
  float    co2Ndir;
  uint32_t nowMs;
  // 门开/关门后 5 分钟的扰动窗口：暂停状态迁移与基线更新，避免把开门换气
  // 造成的 tVOC 尖峰当成腐败信号。标记位留给上层写进报文，供人工核对。
  bool     disturbed = false;
};

struct RiskOutput {
  float       score;
  RiskState   state;
  RiskFeatures feat;
  uint8_t     ruleHits;      // bit0: RH 规则  bit1: 高温高湿规则
  bool        baselineValid;
};

class RiskEngine {
 public:
  bool begin();
  RiskOutput update(const RiskInputs& in);

  // 强制重新标定（换仓、换粮、清洗过传感器之后调用）
  void forceRecalibration();

  bool     baselineValid() const { return baselineValid_; }
  float    baselineTvoc()  const { return baselineTvoc_; }
  float    baselineCo2()   const { return baselineCo2_; }
  uint32_t baselineAgeDays() const;
  RiskState state()        const { return state_; }
  float    lastScore()     const { return lastScore_; }
  float    lastSlopePpbPerMin() const { return lastSlope_; }

  RiskWeights& weights() { return w_; }
  void setWeights(const RiskWeights& w);
  static RiskWeights defaultWeights();

  void save();
  void load();

 private:
  void   transitionTo(RiskState s, uint32_t nowMs);
  void   pushSlope(uint32_t nowMs, float v);
  float  computeSlope() const;
  void   pushCal(float tvoc);
  void   pushCo2(float v);
  float  calPercentile25() const;
  float  co2Median() const;

  Preferences prefs_;
  RiskWeights w_{-3.20f, 0.90f, 1.10f, 1.00f, 0.60f, 0.50f};

  float baselineTvoc_ = 250.0f;
  float baselineRef_  = 250.0f;   // 标定当时的基线，用于限制慢速漂移上限
  float baselineCo2_  = 600.0f;
  bool  baselineValid_ = false;

  uint16_t calRing_[CAL_RING_SIZE] = {0};
  uint16_t calN_ = 0;
  uint16_t co2Ring_[CAL_RING_SIZE] = {0};
  uint16_t co2N_ = 0;

  struct SlopePt {
    uint32_t ms;
    float    v;
  };
  SlopePt slope_[SLOPE_RING_SIZE];
  uint8_t slopeHead_  = 0;
  uint8_t slopeCount_ = 0;

  RiskState state_ = RISK_CALIBRATING;
  uint8_t  upCnt_     = 0;
  uint8_t  downCnt_   = 0;
  uint8_t  rhHighCnt_ = 0;
  uint32_t lastTransitionMs_ = 0;
  uint32_t baselineSampleCount_ = 0;  // 掉电可恢复的"基线年龄"
  float    lastScore_ = 0.0f;
  float    lastSlope_ = 0.0f;
};
