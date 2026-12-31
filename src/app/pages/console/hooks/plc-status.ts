import { formatPlcShortLabel } from "./plc-display-name";
import type { PlcLifecycle, PlcRuntimeState } from "./plc-runtime-types";
import { runtimeProjectMismatch, runtimeVersionMismatch } from "./project-verify";

/** 只有 normal 能用，其余状态下这台主控的模型和电机都按离线处理 */
export type PlcTone = "normal" | "offline" | "warning" | "busy" | "failed";

export type PlcStatus = {
  plcId: number;
  /** 简称，如 PLC-02 */
  name: string;
  label: string;
  tone: PlcTone;
  simulation: boolean;
  /** 连着，但里面不是当前工程：要下载 */
  projectMismatch: boolean;
};

const LIFECYCLE_STATE: Record<PlcLifecycle, Pick<PlcStatus, "label" | "tone">> = {
  normal: { label: "正常", tone: "normal" },
  suspended: { label: "挂起", tone: "warning" },
  configuring: { label: "配置中", tone: "busy" },
  initializing: { label: "初始化", tone: "busy" },
  configFailed: { label: "配置失败", tone: "failed" },
};

const stateOf = (runtime: PlcRuntimeState): Pick<PlcStatus, "label" | "tone"> => {
  if (runtime.connection !== "connected") return { label: "离线", tone: "offline" };
  if (runtimeVersionMismatch(runtime)) return { label: "版本不一致", tone: "warning" };
  if (runtimeProjectMismatch(runtime)) return { label: "工程不匹配", tone: "warning" };
  return LIFECYCLE_STATE[runtime.lifecycle];
};

/** 每台主控单独判断：已连接、状态正常、工程一致才能用。一台不能用只影响它自己的模型 */
export const isPlcUsable = (runtime: PlcRuntimeState): boolean => stateOf(runtime).tone === "normal";

/** index 是主控在工程里的序号（从 0 起） */
export const plcStatusOf = (runtime: PlcRuntimeState, index: number): PlcStatus => ({
  plcId: runtime.plcId,
  name: formatPlcShortLabel(index),
  ...stateOf(runtime),
  simulation: runtime.simulation,
  projectMismatch: runtime.connection === "connected" && runtimeProjectMismatch(runtime),
});

export type PlcSummary = {
  /** 都正常写「正常」；一台有问题写是哪台，几台同样的问题写台数 */
  label: string;
  tone: PlcTone | "none";
  /** 连着的主控开没开仿真；some 是有的开、有的没开 */
  simulation: "none" | "all" | "some";
  plcs: PlcStatus[];
};

/** 头部的一句话。runtimes 按工程里主控的顺序 */
export const summarizePlcs = (runtimes: readonly PlcRuntimeState[]): PlcSummary => {
  const plcs = runtimes.map(plcStatusOf);
  if (plcs.length === 0) return { label: "未配置", tone: "none", simulation: "none", plcs };
  const connected = plcs.filter((plc) => plc.tone !== "offline");
  const simulating = connected.filter((plc) => plc.simulation).length;
  const simulation = simulating === 0 ? "none" : simulating === connected.length ? "all" : "some";
  const bad = plcs.filter((plc) => plc.tone !== "normal");
  const first = bad[0];
  if (!first) return { label: "正常", tone: simulation === "some" ? "warning" : "normal", simulation, plcs };
  const same = bad.every((plc) => plc.label === first.label);
  if (bad.length === plcs.length) {
    return { label: same ? first.label : "都不可用", tone: same ? first.tone : "warning", simulation, plcs };
  }
  const label = bad.length === 1 ? `${first.name} ${first.label}` : `${bad.length} 台${same ? first.label : "异常"}`;
  return { label, tone: "warning", simulation, plcs };
};
