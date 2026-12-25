#include "risk_engine.h"

#include <math.h>

#include "config.h"
#include "envmath.h"
#include "model_hook.h"

// ---------------------------------------------------------------------------
//  小工具
// ---------------------------------------------------------------------------
static inline float clampf(float v, float lo, float hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

// 插入排序（128 点以内，每 2 小时一次，开销可以忽略；比引入 <algorithm>
// 更能避免 Arduino 的 min/max 宏与标准库打架）
static void insertionSort(uint16_t* a, uint16_t n) {
  for (uint16_t i = 1; i < n; ++i) {
    const uint16_t key = a[i];
    int32_t j = (int32_t)i - 1;
    while (j >= 0 && a[j] > key) {
      a[j + 1] = a[j];
      --j;
    }
    a[j + 1] = key;
  }
}

// ---------------------------------------------------------------------------
//  生命周期
// ---------------------------------------------------------------------------
RiskWeights RiskEngine::defaultWeights() {
  return RiskWeights{-3.20f, 0.90f, 1.10f, 1.00f, 0.60f, 0.50f};
}

bool RiskEngine::begin() {
  load();
  if (baselineValid_) {
    state_ = RISK_NORMAL;
    DBG("risk: baseline restored (tvoc=%.0f ppb, co2=%.0f ppm, age=%u d)",
        baselineTvoc_, baselineCo2_, (unsigned)baselineAgeDays());
  } else {
    state_ = RISK_CALIBRATING;
    DBG("risk: no baseline, entering calibration (%d samples)", CAL_SAMPLES);
  }
  lastTransitionMs_ = millis();
  return true;
}

void RiskEngine::transitionTo(RiskState s, uint32_t nowMs) {
  if (s == state_) return;
  DBG("risk: state %s -> %s", riskStateName(state_), riskStateName(s));
  state_            = s;
  lastTransitionMs_ = nowMs;
  upCnt_            = 0;
  downCnt_          = 0;
}

void RiskEngine::forceRecalibration() {
  baselineValid_        = false;
  calN_                 = 0;
  co2N_                 = 0;
  slopeCount_           = 0;
  slopeHead_            = 0;
  baselineSampleCount_  = 0;
  rhHighCnt_            = 0;
  state_                = RISK_CALIBRATING;
  lastTransitionMs_     = millis();
  save();
  DBG("risk: force recalibration");
}

// ---------------------------------------------------------------------------
//  基线标定缓冲
// ---------------------------------------------------------------------------
void RiskEngine::pushCal(float tvoc) {
  if (calN_ >= CAL_RING_SIZE) return;
  calRing_[calN_++] = (uint16_t)clampf(tvoc, 0.0f, 60000.0f);
}

void RiskEngine::pushCo2(float v) {
  if (co2N_ >= CAL_RING_SIZE) return;
  co2Ring_[co2N_++] = (uint16_t)clampf(v, 400.0f, 60000.0f);
}

float RiskEngine::calPercentile25() const {
  if (calN_ < 8) return 250.0f;
  uint16_t tmp[CAL_RING_SIZE];
  for (uint16_t i = 0; i < calN_; ++i) tmp[i] = calRing_[i];
  insertionSort(tmp, calN_);
  // 取 25 分位而不是中位数：仓储空气里偶发的开门、清扫、喷药会把分布右偏，
  // 低分位更接近"真正的本底"。
  return (float)tmp[calN_ / 4];
}

float RiskEngine::co2Median() const {
  if (co2N_ < 8) return 600.0f;
  uint16_t tmp[CAL_RING_SIZE];
  for (uint16_t i = 0; i < co2N_; ++i) tmp[i] = co2Ring_[i];
  insertionSort(tmp, co2N_);
  return (float)tmp[co2N_ / 2];
}

// ---------------------------------------------------------------------------
//  趋势回归
// ---------------------------------------------------------------------------
void RiskEngine::pushSlope(uint32_t nowMs, float v) {
  slope_[slopeHead_].ms = nowMs;
  slope_[slopeHead_].v  = v;
  slopeHead_ = (uint8_t)((slopeHead_ + 1) % SLOPE_RING_SIZE);
  if (slopeCount_ < SLOPE_RING_SIZE) ++slopeCount_;
}

float RiskEngine::computeSlope() const {
  if (slopeCount_ < 4) return 0.0f;

  const uint8_t newestIdx =
      (uint8_t)((slopeHead_ + SLOPE_RING_SIZE - 1) % SLOPE_RING_SIZE);
  const uint32_t newestMs = slope_[newestIdx].ms;
  const uint32_t windowMs = (uint32_t)SLOPE_WINDOW_S * 1000UL;
  const uint32_t cutoff   = (newestMs > windowMs) ? (newestMs - windowMs) : 0;

  float sx = 0, sy = 0, sxx = 0, sxy = 0;
  uint16_t n = 0;

  for (uint8_t i = 0; i < slopeCount_; ++i) {
    const uint8_t idx =
        (uint8_t)((slopeHead_ + SLOPE_RING_SIZE - slopeCount_ + i) % SLOPE_RING_SIZE);
    const SlopePt& p = slope_[idx];
    if (p.ms < cutoff) continue;
    const float x = (float)((int32_t)(p.ms - newestMs)) / 60000.0f;  // 分钟，≤0
    sx  += x;
    sy  += p.v;
    sxx += x * x;
    sxy += x * p.v;
    ++n;
  }

  if (n < 4) return 0.0f;
  const float nf    = (float)n;
  const float denom = nf * sxx - sx * sx;
  if (fabsf(denom) < 1e-6f) return 0.0f;
  return (nf * sxy - sx * sy) / denom;  // ppb / min
}

// ---------------------------------------------------------------------------
//  主入口
// ---------------------------------------------------------------------------
RiskOutput RiskEngine::update(const RiskInputs& in) {
  RiskOutput out;
  out.score         = 0.0f;
  out.state         = state_;
  out.ruleHits      = 0;
  out.baselineValid = baselineValid_;
  out.feat          = RiskFeatures{1.0f, 0.0f, 0.0f, 10.0f, 0.0f};

  // ===== 阶段零：开门扰动窗口 =====
  // 门磁给出"这次 VOC 上翘是人为换气/取粮"的证据。宁可晚几分钟判，
  // 也不把一次开门当成一次腐败。保持上一次分数与状态，不更新基线、
  // 不推斜率、不移动状态机；窗口结束后从原状态继续。
  if (in.disturbed) {
    out.score         = lastScore_;
    out.state         = state_;
    out.ruleHits      = 0;
    out.baselineValid = baselineValid_;
    return out;
  }

  // ===== 阶段一：基线标定中 =====
  if (!baselineValid_) {
    pushCal(in.tvocComp);
    if (in.ndirValid) pushCo2(in.co2Ndir);

    if (calN_ >= CAL_SAMPLES) {
      baselineTvoc_ = calPercentile25();
      if (baselineTvoc_ < 30.0f) baselineTvoc_ = 30.0f;  // 冷启动时传感器未稳定
      baselineRef_  = baselineTvoc_;
      baselineCo2_  = co2Median();
      baselineValid_ = true;
      baselineSampleCount_ = 0;
      save();
      transitionTo(RISK_NORMAL, in.nowMs);
      DBG("risk: calibrated baseline tvoc=%.0f co2=%.0f", baselineTvoc_, baselineCo2_);
    }

    out.state         = state_;
    out.baselineValid = baselineValid_;
    return out;
  }

  // ===== 阶段二：特征提取 =====
  pushSlope(in.nowMs, in.tvocComp);
  const float slopePpbPerMin = computeSlope();
  lastSlope_ = slopePpbPerMin;

  RiskFeatures f;
  f.tvocNorm  = clampf(in.tvocComp / fmaxf(baselineTvoc_, 1.0f), 0.05f, 50.0f);
  f.slopeNorm = slopePpbPerMin / fmaxf(baselineTvoc_, 1.0f) * 60.0f;
  f.rhExcess  = clampf((in.rhPct - 70.0f) / 30.0f, 0.0f, 1.0f);
  f.dewGap    = in.tC - yidunDewPointC(in.tC, in.rhPct);
  f.co2Delta  = in.ndirValid ? fmaxf(0.0f, in.co2Ndir - baselineCo2_) : 0.0f;

  const float dewTerm =
      (f.dewGap >= DEW_GAP_WARN_C) ? 0.0f
                                   : (DEW_GAP_WARN_C - f.dewGap) / DEW_GAP_WARN_C;

  // ===== 阶段三：打分 =====
  const float lv  = log2f(fmaxf(f.tvocNorm, 0.5f));
  const float sn  = clampf(f.slopeNorm, -8.0f, 8.0f);
  const float dwt = clampf(dewTerm, 0.0f, 1.5f);
  const float cd  = clampf(f.co2Delta / 800.0f, 0.0f, 3.0f);

  const float z = w_.b0 + w_.wVoc * lv + w_.wSlope * sn + w_.wRh * f.rhExcess +
                  w_.wDew * dwt + w_.wCo2 * cd;
  float score = 1.0f / (1.0f + expf(-z));

  // 外部模型（若部署）：融合而不是替换。冗余是工业界标准做法，
  // 也避免"模型一挂，系统变瞎"。
  const float feats[YIDUN_MODEL_FEATURE_COUNT] = {lv, sn, f.rhExcess, dwt, cd};
  const float modelScore = yidunModelScore(feats, YIDUN_MODEL_FEATURE_COUNT);
  if (modelScore >= 0.0f) {
    score = clampf(0.7f * modelScore + 0.3f * score, 0.0f, 1.0f);
  }

  // ===== 阶段四：规则兜底（不可被模型覆盖）=====
  uint8_t rules = 0;

  if (in.rhPct >= RULE_RH_HIGH_PCT) {
    if (rhHighCnt_ < 255) ++rhHighCnt_;
  } else {
    rhHighCnt_ = 0;
  }
  if (rhHighCnt_ >= RULE_RH_CONFIRM) {
    rules |= 0x01;
    // 高湿是霉变的必要条件，即便 VOC 还没动，也不能让它停在"正常"
    if (score < SCORE_ENTER_CRITICAL + 0.05f) score = SCORE_ENTER_CRITICAL + 0.05f;
  }

  if (in.tC >= RULE_TAINT_T_C && in.rhPct >= RULE_TAINT_RH_PCT) {
    rules |= 0x02;
    if (score < SCORE_ENTER_ALERT + 0.02f) score = SCORE_ENTER_ALERT + 0.02f;
  }

  score = clampf(score, 0.0f, 1.0f);

  // ===== 阶段五：带迟滞的状态机 =====
  const uint32_t now     = in.nowMs;
  const bool     dwellOk = (now - lastTransitionMs_) >= MIN_STATE_DWELL_MS;

  switch (state_) {
    case RISK_NORMAL: {
      upCnt_   = (score >= SCORE_ENTER_CRITICAL) ? (uint8_t)(upCnt_ + 1) : 0;
      downCnt_ = 0;
      if (dwellOk && upCnt_ >= CONFIRM_UP_SAMPLES) {
        const bool goAlert =
            (score >= SCORE_ENTER_ALERT) && (upCnt_ >= CONFIRM_ALERT_SAMPLES);
        transitionTo(goAlert ? RISK_ALERT : RISK_CRITICAL, now);
      }
      break;
    }
    case RISK_CRITICAL: {
      upCnt_   = (score >= SCORE_ENTER_ALERT) ? (uint8_t)(upCnt_ + 1) : 0;
      downCnt_ = (score <= SCORE_EXIT_CRITICAL) ? (uint8_t)(downCnt_ + 1) : 0;
      if (dwellOk && upCnt_ >= CONFIRM_ALERT_SAMPLES) {
        transitionTo(RISK_ALERT, now);
      } else if (dwellOk && downCnt_ >= CONFIRM_DOWN_SAMPLES) {
        transitionTo(RISK_NORMAL, now);
      }
      break;
    }
    case RISK_ALERT: {
      upCnt_   = 0;
      downCnt_ = (score <= SCORE_EXIT_ALERT) ? (uint8_t)(downCnt_ + 1) : 0;
      if (dwellOk && downCnt_ >= CONFIRM_DOWN_SAMPLES) {
        transitionTo(RISK_CRITICAL, now);
      }
      break;
    }
    default: {
      transitionTo(RISK_NORMAL, now);
      break;
    }
  }

  // ===== 阶段六：基线慢速跟随 =====
  // 只在"正常且平稳"时允许更新，且向上漂移有 1.5 倍上限。
  // 这一条能挡住"传感器整体老化导致基线一路上移、最后再也报不出警"这种
  // 慢性失效——这是真实部署里最常见的失败模式。
  if (state_ == RISK_NORMAL && fabsf(f.slopeNorm) < 0.3f) {
    const float cap    = baselineRef_ * 1.5f;
    const float target = fminf(in.tvocComp, cap);
    baselineTvoc_ += 0.002f * (target - baselineTvoc_);
  }

  if (baselineSampleCount_ < 0xFFFFFFFFUL) ++baselineSampleCount_;

  lastScore_ = score;

  out.score         = score;
  out.state         = state_;
  out.feat          = f;
  out.ruleHits      = rules;
  out.baselineValid = true;
  return out;
}

uint32_t RiskEngine::baselineAgeDays() const {
  // 用采样次数折算年龄，而不是墙上时间：掉电重启后依然准确
  const uint64_t seconds =
      (uint64_t)baselineSampleCount_ * (uint64_t)REPORT_PERIOD_S;
  return (uint32_t)(seconds / 86400ULL);
}

// ---------------------------------------------------------------------------
//  持久化
// ---------------------------------------------------------------------------
void RiskEngine::setWeights(const RiskWeights& w) {
  w_ = w;
  save();
}

void RiskEngine::save() {
  prefs_.begin("yidun", false);
  prefs_.putBool("blOk", baselineValid_);
  prefs_.putFloat("blV", baselineTvoc_);
  prefs_.putFloat("blR", baselineRef_);
  prefs_.putFloat("blC", baselineCo2_);
  prefs_.putULong("blN", baselineSampleCount_);
  prefs_.putFloat("w0", w_.b0);
  prefs_.putFloat("w1", w_.wVoc);
  prefs_.putFloat("w2", w_.wSlope);
  prefs_.putFloat("w3", w_.wRh);
  prefs_.putFloat("w4", w_.wDew);
  prefs_.putFloat("w5", w_.wCo2);
  prefs_.end();
}

void RiskEngine::load() {
  prefs_.begin("yidun", true);
  baselineValid_       = prefs_.getBool("blOk", false);
  baselineTvoc_        = prefs_.getFloat("blV", 250.0f);
  baselineRef_         = prefs_.getFloat("blR", baselineTvoc_);
  baselineCo2_         = prefs_.getFloat("blC", 600.0f);
  baselineSampleCount_ = prefs_.getULong("blN", 0);
  w_.b0     = prefs_.getFloat("w0", w_.b0);
  w_.wVoc   = prefs_.getFloat("w1", w_.wVoc);
  w_.wSlope = prefs_.getFloat("w2", w_.wSlope);
  w_.wRh    = prefs_.getFloat("w3", w_.wRh);
  w_.wDew   = prefs_.getFloat("w4", w_.wDew);
  w_.wCo2   = prefs_.getFloat("w5", w_.wCo2);
  prefs_.end();

  if (baselineTvoc_ < 1.0f) baselineTvoc_ = 250.0f;
  if (baselineRef_ < 1.0f)  baselineRef_  = baselineTvoc_;
}
