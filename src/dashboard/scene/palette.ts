/** 星系配色：3D 与 2D 共用，避免降级后颜色跳变 */
export const GALAXY_PALETTE: readonly string[] = [
  '#7bd6ff',
  '#b69cff',
  '#ff9ad5',
  '#ffd479',
  '#8ef0c0',
  '#ff8f7a',
  '#9fb6ff',
  '#d8f27a',
];

export function paletteAt(index: number): string {
  const color = GALAXY_PALETTE[index % GALAXY_PALETTE.length];
  return color ?? GALAXY_PALETTE[0] ?? '#7bd6ff';
}
