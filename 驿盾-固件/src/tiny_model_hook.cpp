// =============================================================================
//  默认模型桩（弱符号）
//
//  返回 -1 表示"没有部署外部模型"，RiskEngine 会自动使用内置 logistic 评分。
//  这个文件的作用是让工程在【零依赖】状态下可编译、可运行——很多参赛工程的
//  原型代码第一版就跑不起来，往往就是因为把可选的 AI 部分写成了硬依赖。
//
//  覆盖方法见 model_hook.h 顶部注释。
// =============================================================================
#include "model_hook.h"

extern "C" __attribute__((weak)) float yidunModelScore(const float* features, uint8_t count) {
  (void)features;
  (void)count;
  return -1.0f;
}
