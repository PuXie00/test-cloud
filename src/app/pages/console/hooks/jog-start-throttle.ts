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
/** 屏幕按钮正按着点动。起动被拒时区分「别处在点动」和「起动间隔还没到」。 */
export const isScreenJogging = () => owner === "screen";

/** 按住等停稳最多等这么久，超过就要重按，免得过了很久才突然动起来 */
export const JOG_WAIT_LIMIT_MS = 10_000;

const waitListeners = new Set<() => void>();
/** 还在等停稳、没有发出的点动 */
export const onWaitingJogCancelled = (listener: () => void): (() => void) => {
  waitListeners.add(listener);
  return () => { waitListeners.delete(listener); };
};
/** 按了停止或总停止：等着的点动作罢，停稳后也不起动，须松开重按 */
export const cancelWaitingJog = (): void => {
  for (const listener of waitListeners) listener();
};

type JogKind = "model" | "motor";
// 减速时间由搭建参数决定，这里只防止记录一直留着，把以后别处引起的运动认成本次点动。
const COAST_LIMIT_MS = 10_000;
let coast: { kind: JogKind; axis: number; ids: readonly number[]; at: number } | undefined;

/** 松开点动后设备还会减速一段。记下是哪组设备、哪根轴，再次点动时才知道能不能接着动。 */
export const noteJogReleased = (kind: JogKind, axis: number, ids: readonly number[]): void => {
  coast = { kind, axis, ids: [...ids], at: performance.now() };
};

/** 本台下发了别的运动，之后的「运动中」不再是点动的减速 */
export const forgetJogCoast = (kind: JogKind, ids: readonly number[]): void => {
  if (coast?.kind === kind && coast.ids.some((id) => ids.includes(id))) coast = undefined;
};

export const readJogCoast = (kind: JogKind, id: number): { axis: number; ageMs: number } | undefined => {
  if (coast?.kind !== kind || !coast.ids.includes(id)) return undefined;
  const ageMs = performance.now() - coast.at;
  return ageMs < COAST_LIMIT_MS ? { axis: coast.axis, ageMs } : undefined;
};
