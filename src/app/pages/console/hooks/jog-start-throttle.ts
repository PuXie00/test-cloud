export const JOG_START_INTERVAL_MS = 500;

let nextStartAt = 0;

/** 控台的模型点动与调试轴点动共用起动间隔。松开停止直接走原来的发送路径。 */
export const tryStartJog = (): boolean => {
  const now = performance.now();
  if (now < nextStartAt) return false;
  nextStartAt = now + JOG_START_INTERVAL_MS;
  return true;
};

// 一次按住只占用一次起动间隔，连续调速不重复申请。
let owner: "screen" | "panel" | undefined;
const begin = (source: NonNullable<typeof owner>) => {
  if (owner || !tryStartJog()) return false;
  owner = source;
  return true;
};
export const tryStartScreenJog = () => begin("screen");
export const tryStartPanelJog = () => begin("panel");
export const endScreenJog = () => { if (owner === "screen") owner = undefined; };
export const endPanelJog = () => { if (owner === "panel") owner = undefined; };
