#pragma once
// ============================================================================
//  自动生成 —— 请勿手工编辑
//  由 tools/train_risk_model.py 生成
//
//  用法：把下面 6 个数替换到 firmware/include/risk_engine.h 里
//        RiskEngine 的默认权重，或通过串口/Web 写入 NVS（推荐，不用重烧固件）。
//
//  训练样本：86460 条，正例占比 40.3%
//  指标：acc=0.976  prec=0.983  rec=0.966  f1=0.974  auc=0.998
//  检出提前量中位数：492 分钟
// ============================================================================

#define YIDUN_MODEL_B0     -4.21679f
#define YIDUN_MODEL_W_VOC  4.66994f
#define YIDUN_MODEL_W_SLOPE 0.04398f
#define YIDUN_MODEL_W_RH   -6.83712f
#define YIDUN_MODEL_W_DEW  7.61063f
#define YIDUN_MODEL_W_CO2  9.80025f
