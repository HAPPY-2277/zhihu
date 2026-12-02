/**
 * 调试日志开关（T5-2）。
 *
 * 为什么不在各处直接调 console.debug：MV3 内容脚本的日志会长期留在用户控制台里，
 * 交付版应当一条都不留。构建时把 `__ZHPET_DEBUG__` 注入成 false，
 * `if (DEBUG)` 连同参数表达式一起被压缩器消掉；开发与单测环境取不到该常量时按 false 处理。
 *
 * warn / error 不在此列：它们是真实故障信号，交付版保留。
 */
declare const __ZHPET_DEBUG__: boolean | undefined;

export const DEBUG = typeof __ZHPET_DEBUG__ === 'boolean' ? __ZHPET_DEBUG__ : false;

/** 只在调试构建里输出；参数在构建后不会被求值 */
export function dlog(...args: unknown[]): void {
  if (DEBUG) console.debug(...args);
}
