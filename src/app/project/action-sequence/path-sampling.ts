/** 只限制轨迹线的几何精度。时间轴、播放游标和下发曲线仍使用原始时长。 */
const MAX_PATH_INTERVALS = 240;

export const motionPathSampleStepMs = (totalMs: number, requestedMs = 100): number => {
  const step = Number.isFinite(requestedMs) && requestedMs > 0 ? requestedMs : 100;
  return Math.max(1, Math.ceil(totalMs / MAX_PATH_INTERVALS / step)) * step;
};

/** 共用一个时间网格，挂载子模型与父模型的轨迹必须在同一时刻取样。 */
export function pathSampleTimes(totalMs: number, requestedMs: number, boundaries: Iterable<number>): number[] {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return [0];
  const step = motionPathSampleStepMs(totalMs, requestedMs);
  const times = new Set([0, totalMs]);
  for (let i = 1; i < MAX_PATH_INTERVALS && i * step < totalMs; i++) times.add(i * step);
  // 保留错峰出发、折点和到位时刻，避免长动作中的短区间被等距采样跳过。
  for (const t of boundaries) {
    if (t > 0 && t < totalMs) times.add(t);
  }
  return [...times].sort((a, b) => a - b);
}
