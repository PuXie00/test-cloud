import { describe, expect, it } from "vitest";
import { parseMotorDescription } from "../electron/main/getConfig/parsers/motor";
import sv660 from "../Configs/motors/SV660.json";

describe("motor diagnostic capability", () => {
  it("recognizes a hidden monitoring command without exposing an operator button", () => {
    const model = parseMotorDescription(sv660, "SV660");
    expect(model?.supportsAxisDiagnostics).toBe(true);
    expect(model?.variableOperation.some(op => op.id === "readAxisDiagnosticsPolling")).toBe(false);
  });

  it("保留 SV660 单轴诊断输入、输出的位掩码和名称", () => {
    const model = parseMotorDescription(sv660, "SV660");
    expect(model?.stateAttributes.find(field => field.id === "ioInputState")?.values).toEqual([
      [1, "上限位"], [2, "下限位"], [4, "极限开关"], [8, "刹车1反馈"], [16, "刹车2反馈"],
    ]);
    expect(model?.stateAttributes.find(field => field.id === "ioOutputState")?.values).toEqual([
      [1, "DO1"], [2, "DO2"], [4, "DO3"],
    ]);
  });

  it("leaves monitoring available for models that only have basic polling", () => {
    const model = parseMotorDescription({ ...sv660, Monitoring: sv660.Monitoring.slice(0, 1) }, "basic");
    expect(model?.supportsAxisDiagnostics).toBe(false);
  });
});
