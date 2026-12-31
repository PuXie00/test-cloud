import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@shared/csocket/protocol";
import type { PlcRuntimeState } from "./plc-runtime-types";
import { isPlcUsable, summarizePlcs } from "./plc-status";

const plc = (overrides: Partial<PlcRuntimeState> = {}): PlcRuntimeState =>
  ({ plcId: 1, connection: "connected", simulation: false, lifecycle: "normal", ...overrides });
const offline = (overrides: Partial<PlcRuntimeState> = {}) =>
  plc({ connection: "disconnected", lifecycle: "suspended", lifecycleReason: "未连接", ...overrides });
const mismatch = () => plc({ protocolVersion: PROTOCOL_VERSION, proVerify: 1 });
const headline = (...runtimes: PlcRuntimeState[]) => {
  const { label, tone, simulation } = summarizePlcs(runtimes.map((runtime, index) => ({ ...runtime, plcId: index + 1 })));
  return [label, tone, simulation];
};

describe("每台主控单独判断", () => {
  it("已连接、状态正常、工程一致才能用", () => {
    expect(isPlcUsable(plc())).toBe(true);
    expect([offline(), mismatch(), plc({ lifecycle: "suspended" }), plc({ lifecycle: "initializing" }),
      plc({ lifecycle: "configuring" }), plc({ lifecycle: "configFailed" })].map(isPlcUsable)).toEqual(Array(6).fill(false));
  });

  it("离线和挂起分开写；离线的不算工程不匹配，不用下载", () => {
    const { plcs } = summarizePlcs([offline({ protocolVersion: PROTOCOL_VERSION, proVerify: 1 }), plc({ plcId: 2, lifecycle: "suspended" }),
      { ...mismatch(), plcId: 3 }]);
    expect(plcs.map(({ name, label, tone, projectMismatch }) => [name, label, tone, projectMismatch])).toEqual([
      ["PLC-01", "离线", "offline", false], ["PLC-02", "挂起", "warning", false], ["PLC-03", "工程不匹配", "warning", true],
    ]);
  });
});

describe("头部的一句话", () => {
  it.each([
    ["没有主控", [], ["未配置", "none", "none"]],
    ["都正常", [plc(), plc()], ["正常", "normal", "none"]],
    ["一台离线写是哪台", [plc(), offline(), plc()], ["PLC-02 离线", "warning", "none"]],
    ["一台初始化", [plc(), plc({ lifecycle: "initializing" })], ["PLC-02 初始化", "warning", "none"]],
    ["一台工程不匹配", [plc(), plc(), mismatch()], ["PLC-03 工程不匹配", "warning", "none"]],
    ["几台同样的问题写台数", [plc(), offline(), offline()], ["2 台离线", "warning", "none"]],
    ["问题不同", [plc(), offline(), mismatch()], ["2 台异常", "warning", "none"]],
    ["全部离线", [offline(), offline()], ["离线", "offline", "none"]],
    ["全部初始化", [plc({ lifecycle: "initializing" }), plc({ lifecycle: "initializing" })], ["初始化", "busy", "none"]],
    ["只有一台并且配置失败", [plc({ lifecycle: "configFailed" })], ["配置失败", "failed", "none"]],
    ["全都不能用、原因不同", [offline(), mismatch()], ["都不可用", "warning", "none"]],
    ["都在仿真", [plc({ simulation: true }), plc({ simulation: true })], ["正常", "normal", "all"]],
    ["有的仿真有的实机要变黄", [plc({ simulation: true }), plc()], ["正常", "warning", "some"]],
    ["离线那台最后的仿真状态不算", [plc({ simulation: true }), offline()], ["PLC-02 离线", "warning", "all"]],
  ] as const)("%s", (_name, runtimes, expected) => {
    expect(headline(...runtimes)).toEqual(expected);
  });
});
