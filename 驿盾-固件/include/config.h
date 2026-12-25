#pragma once
// =============================================================================
//  驿盾 YIDUN — 全局配置
//
//  设计原则：所有可调参数集中在这一个文件里。改引脚、改阈值、改时序，
//  都只动这里，业务代码不出现魔法数字。
//
//  答辩时的说法：「我们把它做成了一张参数表，换一个仓储品类只需要改这张表，
//  不需要改代码」——这句话背后就是本文件。
// =============================================================================
#include <Arduino.h>

// ---------------------------------------------------------------------------
//  角色
// ---------------------------------------------------------------------------
#define YIDUN_ROLE_NODE     1
#define YIDUN_ROLE_GATEWAY  2

#ifndef YIDUN_ROLE
#define YIDUN_ROLE YIDUN_ROLE_NODE
#endif

#define IS_NODE()    (YIDUN_ROLE == YIDUN_ROLE_NODE)
#define IS_GATEWAY() (YIDUN_ROLE == YIDUN_ROLE_GATEWAY)

// ---------------------------------------------------------------------------
//  编译期开关（在 platformio.ini 的 build_flags 里加 -DXXX 启用）
// ---------------------------------------------------------------------------
//  YIDUN_HAS_SCD41       增强版 NDIR CO2（SCD41，裸片）
//  YIDUN_HAS_4G          增强版蜂窝告警（Air780E / Cat.1，AT 指令）
//  YIDUN_HAS_DOOR        仓门磁开关（默认启用；不装则读为常闭）
//  YIDUN_HAS_FAN_CURRENT 风机电流反馈（INA219，默认启用；探测不到自动降级）
//  YIDUN_HAS_GRAIN_TEMP  粮堆温度探头（DS18B20 ×3，默认启用；探测不到自动降级）
//  YIDUN_DUTY_CYCLE      电池工况：周期唤醒 + 深度睡眠（与常供电演示模式互斥）
//  YIDUN_USE_TFLM        接 TFLite Micro int8 模型（见 tiny_model_hook.cpp）
//  YIDUN_DEBUG_SERIAL    串口调试输出
//
//  现场升级的三件硬件都是"可选传感器"：没接时不阻塞启动，只是对应字段无效。
//  这样同一份固件既能烧到旧板，也能烧到装了门磁/电流计/地温探头的新板。

// ---------------------------------------------------------------------------
//  引脚  —— ESP32-S3-DevKitC-1
// ---------------------------------------------------------------------------
#define PIN_I2C_SDA       8
#define PIN_I2C_SCL       9
#define PIN_I2C_HZ        400000

#define PIN_RELAY_FAN     4     // 通风扇，高电平吸合
#define PIN_RELAY_DEHUM   5     // 除湿模块
#define PIN_BUZZER        6
#define PIN_CHG_EN        7     // 充电使能（高有效，低温时拉低禁充）
#define PIN_RGB           48    // 板载 WS2812；若你的板子是 GPIO38 请改这里
#define PIN_BAT_ADC       1     // ADC1_CH0，电池分压采样
#define PIN_NTC_ADC       2     // ADC1_CH1，NTC 测电池仓温度
#define PIN_BTN           0     // BOOT 键复用为「静音 / 强制重标定」

#define PIN_GSM_TX        17
#define PIN_GSM_RX        18
#define GSM_BAUD          115200

// 现场升级件：门磁、粮堆温度探头。
// 门磁：干簧管/霍尔输出接到 GND，开启仓门时导通到地；内部上拉。
// 粮堆温度：每路 DS18B20 单独一根 1-Wire 总线，DQ 需 4.7 kΩ 上拉到 3.3 V。
// 三路探头的 VDD 接 3.3 V，不要把它们并在同一根 DQ 上——这里用"分线不寻址"，
// 省掉 ROM 搜索，现场坏一根不影响另外两根。
#define PIN_DOOR_SWITCH   13
#define PIN_GRAIN_TEMP_1  14
#define PIN_GRAIN_TEMP_2  15
#define PIN_GRAIN_TEMP_3  16
#define DOOR_OPEN_LEVEL   LOW      // 干簧管对地：LOW = 门开

// 风机电流反馈：INA219 模块挂在同一 I2C 总线，默认地址 0x40。
// 0.1 Ω 分流电阻，量程按 ±8 档（约 ±4 A @ 0.1 Ω）。只测 12 V 直流风扇。
// 如果控制 220 V 交流风机，这里不适用，必须换成电流互感器 + 隔离输出。
#define INA219_ADDR        0x40
#define INA219_SHUNT_OHMS  0.1f
#define FAN_CURRENT_MIN_A  0.05f   // 风机启动后低于此电流视为"有指令无电流"
#define FAN_CURRENT_SAMPLE_MS 1000UL
#define FAN_START_GRACE_MS 3000UL  // 继电器动作到电流稳定的宽限

// ---------------------------------------------------------------------------
//  电气参数
// ---------------------------------------------------------------------------
#define BAT_DIVIDER_RATIO 2.0f          // Vbat = Vadc * ratio
#define BAT_EMPTY_MV      3300
#define BAT_FULL_MV       4150
#define BAT_LOW_MV        3450          // 低于此值置 FLAG_LOW_BATTERY
#define CHG_MIN_TEMP_C    2.0f          // 锂电低温禁充阈值
#define CHG_MAX_TEMP_C    45.0f

#define NTC_R25           10000.0f
#define NTC_BETA          3950.0f
#define NTC_R_TOP         10000.0f

// ---------------------------------------------------------------------------
//  采样时序
//
//  重要：SGP30 的 IAQ 算法要求 1Hz 连续采样，且每次上电后需要约 15 s 预热
//  才给出可信读数。因此"占空比供电"不是一个可以随便开的开关——见
//  sgp30.h 顶部注释与 README「功耗与选型」一节。
// ---------------------------------------------------------------------------
#ifndef REPORT_PERIOD_S
#define REPORT_PERIOD_S        60       // 每 60 s 产出一次完整判定
#endif
#ifndef ACTIVE_WINDOW_MS
#define ACTIVE_WINDOW_MS       30000UL  // 电池工况下每次唤醒的采样时长
#endif
#ifndef SGP30_WARMUP_MS
#define SGP30_WARMUP_MS        15000UL  // 上电后丢弃的预热时长（只在开机时等一次）
#endif
#define SGP30_PERIOD_MS        1000UL   // 规范要求 1Hz
#define SHT41_PERIOD_MS        5000UL
#define SCD41_PERIOD_MS        5000UL
#define DOOR_DEBOUNCE_MS       50UL
#define DOOR_DISTURB_HOLD_MS   300000UL  // 门开/关后 5 分钟内不进风险状态机
#define GRAIN_TEMP_PERIOD_MS   30000UL
#define GRAIN_TEMP_CONVERT_MS  800UL
#define GRAIN_TEMP_MIN_C       -20.0f
#define GRAIN_TEMP_MAX_C       70.0f
#define GRAIN_TEMP_COUNT       3

#ifndef CAL_SAMPLES
#define CAL_SAMPLES            120      // 基线标定样本数（按 60 s/次 ≈ 2 小时）
#endif
#define CAL_RING_SIZE          128
#define SLOPE_WINDOW_S         3600     // 趋势回归窗口
#define SLOPE_RING_SIZE        128
#define HISTORY_CAP            240      // RAM 里保留的历史点

// ---------------------------------------------------------------------------
//  判定阈值
// ---------------------------------------------------------------------------
#define SCORE_ENTER_CRITICAL   0.65f
#define SCORE_EXIT_CRITICAL    0.40f
#define SCORE_ENTER_ALERT      0.85f
#define SCORE_EXIT_ALERT       0.55f

#define CONFIRM_UP_SAMPLES     2        // 升级到「临界」需连续命中次数
#define CONFIRM_ALERT_SAMPLES  3        // 升级到「腐败早期」
#define CONFIRM_DOWN_SAMPLES   3        // 降级需连续命中次数
#define MIN_STATE_DWELL_MS     60000UL  // 状态最短驻留，防抖动

// 规则兜底：任何模型输出都不能覆盖这三条
#define RULE_RH_HIGH_PCT       88.0f
#define RULE_RH_CONFIRM        3
#define RULE_TAINT_T_C         35.0f
#define RULE_TAINT_RH_PCT      80.0f
#define DEW_GAP_WARN_C         2.0f

// ---------------------------------------------------------------------------
//  执行器策略
// ---------------------------------------------------------------------------
#define FAN_BURST_ON_MS        300000UL   // 临界态：开 5 分钟
#define FAN_BURST_OFF_MS       300000UL   //           停 5 分钟
#define FAN_MAX_CONTINUOUS_MS  2700000UL  // 连续运行上限 45 分钟 → 联锁
#define FAN_COOLDOWN_MS        600000UL   // 联锁后强制冷却 10 分钟
#define INEFFECTIVE_WINDOW_MS  7200000UL  // 持续干预 2 小时仍无改善 → 判定无效
#define INEFFECTIVE_DROP_MIN   0.15f      // 「无改善」= score 未下降超过 0.15

// ---------------------------------------------------------------------------
//  网络 / 存储
// ---------------------------------------------------------------------------
#define ESPNOW_CHANNEL         1
#define ESPNOW_PMK             "yidun-2026-pmk01"  // ESP-NOW 要求正好 16 字节
#define WIFI_AP_SSID           "YIDUN"
#define WIFI_AP_PASS           "yidun2026"
// ⚠ AP 与 ESP-NOW 共用同一套射频，信道【必须】一致，否则网关收不到节点。
//   这是这类方案最容易踩、也最难查的坑：WiFi 连得上、ESP-NOW 就是不通。
#define WIFI_AP_CHANNEL        ESPNOW_CHANNEL
#define LOG_MAX_BYTES          (96UL * 1024UL)
#define LOG_READ_TAIL_BYTES    (48UL * 1024UL)

// ---------------------------------------------------------------------------
//  蜂窝告警
// ---------------------------------------------------------------------------
#define GSM_SMS_TARGET         ""        // 运维手机号，留空则跳过短信
#define GSM_APN                "cmnet"
#define GSM_SMS_MIN_INTERVAL   (30UL * 60UL * 1000UL)  // 同一告警 30 分钟去重

// ---------------------------------------------------------------------------
//  调试
// ---------------------------------------------------------------------------
#ifdef YIDUN_DEBUG_SERIAL
#define DBG(fmt, ...) Serial.printf("[%8lu] " fmt "\n", (unsigned long)millis(), ##__VA_ARGS__)
#else
#define DBG(fmt, ...) do {} while (0)
#endif
