import { classifyModelStatus, IDLE_MODEL_STATUS, modelStatusLabel } from "../components/monitor-grid/monitor-status";
import { readJogCoast } from "./jog-start-throttle";

/** 现在能不能起动点动。wait：保持按住，条件满足后自动起动；blocked：松开，处理后重按 */
export type JogClearance = { state: "ready" } | { state: "wait" | "blocked"; notice: string };

export const JOG_READY: JogClearance = { state: "ready" };

const MOVING_MODEL_STATUS = 17;
const STOPPING_MODEL_STATUS = 19;
/** 遥测约 0.43 s 一帧，刚松开时报的静止可能还是上一帧的 */
const COAST_SETTLE_MS = 500;

const axisName = (axis: number) => `虚轴 ${axis + 1}`;

const refusal = (name: string, status: number | null): string => {
  if (status === null) return `${name} 没有状态数据，暂不能点动`;
  switch (status) {
    case 0:
    case 1:
    case 2:
      return `${name} 未耦合，先耦合再点动`;
    case 3:
      return `${name} 耦合中，完成后再操作`;
    case MOVING_MODEL_STATUS:
      return `${name} 正在运动，停稳后再操作`;
    case 18:
      return `${name} 正在执行不可打断的动作，结束后再操作`;
    case STOPPING_MODEL_STATUS:
      return `${name} 正在停止，停稳后再操作`;
    case 255:
      return `${name} 未使能，先使能再点动`;
  }
  const label = modelStatusLabel(status);
  return classifyModelStatus(status) === "alarm" ? `${name} 报警（${label}），先复位` : `${name} ${label}，处理后再点动`;
};

/**
 * 按键板点动某根虚轴前的检查。同一根轴刚松开还在减速，按住等停稳就接着动；
 * 别的轴在减速、不是本次点动引起的运动、不可打断或故障，说明原因并要求重按。
 */
export const modelJogClearance = (
  objects: readonly { id: number; name: string; modelStatus: number | null }[],
  axis: number,
): JogClearance => {
  let waiting: JogClearance | null = null;
  for (const { id, name, modelStatus } of objects) {
    const coast = readJogCoast("model", id);
    if (modelStatus === IDLE_MODEL_STATUS) {
      if (coast && coast.ageMs < COAST_SETTLE_MS) {
        waiting = { state: "wait", notice: `${axisName(coast.axis)} 正在减速，停稳后接着动` };
      }
      continue;
    }
    if (!coast || (modelStatus !== MOVING_MODEL_STATUS && modelStatus !== STOPPING_MODEL_STATUS)) {
      return { state: "blocked", notice: refusal(name, modelStatus) };
    }
    if (coast.axis !== axis) {
      return { state: "blocked", notice: `${axisName(coast.axis)} 正在减速，停稳后再操作` };
    }
    waiting = { state: "wait", notice: `${axisName(axis)} 正在减速，停稳后接着动` };
  }
  return waiting ?? JOG_READY;
};

/** 点动被拒时补充的原因和怎么办；所选物体都静止时没有可说的 */
export const jogRefusalReason = (
  objects: Parameters<typeof modelJogClearance>[0],
  axis: number,
): string | undefined => {
  const clearance = modelJogClearance(objects, axis);
  if (clearance.state === "ready") return undefined;
  return clearance.state === "wait" ? `${axisName(axis)} 正在减速，停稳后再操作` : clearance.notice;
};

/** 按键板点动实轴前的检查，规则同上；电机状态由调试页判断好，这里只分清是不是刚松开的减速 */
export const motorJogClearance = (ids: readonly number[], running: boolean): JogClearance => {
  const coasts = ids.flatMap((id) => readJogCoast("motor", id) ?? []);
  if (!running && !coasts.some((coast) => coast.ageMs < COAST_SETTLE_MS)) return JOG_READY;
  return coasts.length > 0
    ? { state: "wait", notice: "电机正在减速，停稳后接着动" }
    : { state: "blocked", notice: "电机正在运动，停稳后再操作" };
};
