import { describe, expect, it, vi } from "vitest";
import type { CppSocketClient } from "../electron/main/cSocket/client";
import { CsocketApiService } from "../electron/main/cSocket/api";
import type { Motor } from "@/app/pages/console/components/right-sidebar/config-wizard/config-wizard-types";
import { buildMotorParamPayload, onlyNumericDriveParamsChanged } from "@/app/pages/console/hooks/motor-csocket-payload";
import { motorConfigToWizard } from "@/app/project/setup-hydrate";
import { wizardMotorToConfig } from "@/app/project/setup-persist";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => "" },
  BrowserWindow: { getAllWindows: () => [] },
}));

const legacy: Motor = {
  id: 12, plcId: 1, busNo: 0, axisType: 0, productModel: "YZ_AXIS_HOIST_500KG",
  nodeAddress: "1.1", controlledObjectId: null, axisKey: null, selected: false,
  params: { workingStroke: 253 },
};

describe("驱动器限位开关", () => {
  it("旧工程下发默认开启，保存并重开后保留显式关闭，批量配置逐轴计数", async () => {
    const edited = { ...legacy, id: 13, params: { ...legacy.params, xLowerLimitEnable: 0 } };
    const restored = motorConfigToWizard(wizardMotorToConfig(edited));
    expect(restored.params).toEqual({ workingStroke: 253, xLowerLimitEnable: 0 });
    const send = vi.fn().mockResolvedValue({ ok: true, data: { success: true } });
    const api = new CsocketApiService({ send } as unknown as CppSocketClient);
    await api.configureAxisParamMotor([legacy, restored].map(buildMotorParamPayload));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      OptCmd: "Config|axisParam", addr: "0x0020",
      params: [
        expect.objectContaining({ deviceId: 12, paramCount: 12, xUpperLimitEnable: 1, xLowerLimitEnable: 1 }),
        expect.objectContaining({ deviceId: 13, paramCount: 12, xUpperLimitEnable: 1, xLowerLimitEnable: 0 }),
      ],
    }), undefined);
    expect(wizardMotorToConfig(legacy).params).toEqual({ workingStroke: 253 });
  });

  it.each([
    [0, 1, 0, 1],
    ["1", "0", 1, 0],
    [false, true, 0, 1],
    ["", 5, 1, 1],
  ] as const)("分别按枚举处理上下限位值 %s 和 %s", (upper, lower, expectedUpper, expectedLower) => {
    const next = { ...legacy, params: { xUpperLimitEnable: upper, xLowerLimitEnable: lower } };
    expect(buildMotorParamPayload(next).paramCount).toMatchObject({
      xUpperLimitEnable: expectedUpper, xLowerLimitEnable: expectedLower,
    });
    expect(onlyNumericDriveParamsChanged(legacy, { ...next, params: { ...legacy.params, ...next.params } })).toBe(false);
  });
});
