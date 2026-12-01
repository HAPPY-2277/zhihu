/** 足迹页的展示格式化：只做字符串换算，不碰 DOM，便于单测与两个渲染器共用 */

/** 按 Unicode 码点截断，避免把 emoji / 生僻字劈成半个 */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

/** 停留时长的人类口径：不足 1 分钟按秒，超过 1 小时带小时 */
export function formatDwell(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 60_000) return `${Math.round(safe / 1000)} 秒`;
  const minutes = Math.round(safe / 60_000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
}

export function formatPercent(ratio: number, digits = 0): string {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  return `${(clamped * 100).toFixed(digits)}%`;
}

/** 时间轴位置 0..1（本地日）；跨日或异常值夹到边界，不让星球飞出星系 */
export function timeOfDayRatio(ts: number, dayStart: number): number {
  const span = 86_400_000;
  const ratio = (ts - dayStart) / span;
  return Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
}

/** 2026-12-02 → 12/02；不依赖 Intl，避免扩展页与测试环境的时区差异 */
export function shortDate(date: string): string {
  const parts = date.split('-');
  if (parts.length !== 3) return date;
  return `${parts[1]}/${parts[2]}`;
}

/** 星期几，用于日期下拉 */
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayOf(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return '';
  return WEEKDAYS[parsed.getDay()] ?? '';
}
