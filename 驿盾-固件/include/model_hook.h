#pragma once
// =============================================================================
//  模型扩展点
//
//  RiskEngine 每次打分前会调用 yidunModelScore()：
//    - 返回 < 0  → 表示未部署外部模型，使用内置 logistic 评分
//    - 返回 >= 0 → 用该值（与内置评分加权融合，保持冗余）
//
//  接入 TFLite Micro 的做法：
//    1. 用 Edge Impulse / TensorFlow 训练 int8 量化模型，导出 tflite；
//    2. 用 xxd 把模型转成 C 数组，放进 src/model_data.cpp；
//    3. 新建 src/tflm_model.cpp，提供【强符号】yidunModelScore()：
//         const float feats[5] = {...};   // 与 RiskEngine 传入顺序一致
//         填 input tensor → interpreter.Invoke() → 读 output；
//    4. platformio.ini 里加 -DYIDUN_USE_TFLM 和 tensorflow-lite-micro 依赖。
//
//  特征向量顺序（务必一致，否则模型等于随机）：
//    [0] log2(tvoc / baseline)          ∈ [-1, 5.6]
//    [1] slopeNorm（每小时相对变化）      ∈ [-8, 8]
//    [2] rhExcess                        ∈ [0, 1]
//    [3] dewTerm（结露裕度不足量）        ∈ [0, 1.5]
//    [4] co2Delta / 800                  ∈ [0, 3]
// =============================================================================
#include <Arduino.h>

#define YIDUN_MODEL_FEATURE_COUNT 5

#ifdef __cplusplus
extern "C" {
#endif

// 弱符号：默认实现返回 -1（未部署）。部署时提供强定义覆盖即可。
float yidunModelScore(const float* features, uint8_t count);

#ifdef __cplusplus
}
#endif
