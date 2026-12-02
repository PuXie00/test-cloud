import { describe, expect, it } from "vitest";
import { parseMotorDescription } from "../electron/main/getConfig/parsers/motor";
import sv660 from "../Configs/motors/SV660.json";

describe("motor diagnostic capability", () => {
  it("recognizes a hidden monitoring command without exposing an operator button", () => {
    const model = parseMotorDescription(sv660, "SV660");
    expect(model?.supportsAxisDiagnostics).toBe(true);
    expect(model?.variableOperation.some(op => op.id === "readAxisDiagnosticsPolling")).toBe(false);
  });

  it("leaves monitoring available for models that only have basic polling", () => {
    const model = parseMotorDescription({ ...sv660, Monitoring: sv660.Monitoring.slice(0, 1) }, "basic");
    expect(model?.supportsAxisDiagnostics).toBe(false);
  });
});
