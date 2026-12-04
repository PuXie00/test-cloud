export const JOG_START_INTERVAL_MS = 500;

let nextStartAt = 0;

/** 控台的模型点动与调试轴点动共用起动间隔。松开停止直接走原来的发送路径。 */
export const tryStartJog = (): boolean => {
  const now = performance.now();
  if (now < nextStartAt) return false;
  nextStartAt = now + JOG_START_INTERVAL_MS;
  return true;
};
