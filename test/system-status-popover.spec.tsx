// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlcRuntimeState } from "@/app/pages/console/hooks/plc-runtime-types";
import { summarizePlcs } from "@/app/pages/console/hooks/plc-status";
import { SystemStatusPopover } from "@/app/pages/console/components/system-status/system-status-popover";

const { runtime, setSimulationAll } = vi.hoisted(() => ({
  runtime: { list: [] as PlcRuntimeState[] }, setSimulationAll: vi.fn(),
}));
vi.mock("@/app/auth/permissions", () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock("@/app/hot-standby/use-ha-whole-plc-block", () => ({ useHaWholePlcBlock: () => null }));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({
    plcs: runtime.list.map(({ plcId }) => ({ id: plcId })),
    // 每台主控两个模型，其中一个有两台电机
    motors: runtime.list.flatMap(({ plcId }) => [[1, 1], [2, 1], [3, 2], [4, null]].map(([motor, object]) => ({
      id: plcId * 100 + motor!, plcId, controlledObjectId: object === null ? null : plcId * 10 + object!,
    }))),
  }),
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({
  usePlcRuntime: () => ({
    runtimes: runtime.list, summary: summarizePlcs(runtime.list), setSimulationAll, simulationSwitchPending: false,
  }),
}));

const plc = (plcId: number, overrides: Partial<PlcRuntimeState> = {}): PlcRuntimeState =>
  ({ plcId, connection: "connected", simulation: false, lifecycle: "normal", ...overrides });
const offline = (plcId: number) => plc(plcId, { connection: "disconnected", lifecycle: "suspended" });
const open = () => {
  render(<SystemStatusPopover />);
  const trigger = screen.getByRole("button", { name: /^主控：/ });
  fireEvent.click(trigger);
  return trigger;
};

beforeEach(() => { runtime.list = [plc(1), offline(2), plc(3)]; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("一台离线：头部写是哪台，点开一行一台；仿真照样能切", () => {
  const trigger = open();
  expect(trigger.textContent).toBe("PLC-02 离线");
  expect(trigger.getAttribute("aria-label")).toBe("主控：PLC-02 离线");
  expect(within(screen.getByRole("dialog")).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "主控PLC-012 台模型正常", "主控PLC-022 台模型离线", "主控PLC-032 台模型正常",
  ]);
  expect(screen.queryByText("聚合状态")).toBeNull();
  const simulation = screen.getByRole<HTMLButtonElement>("switch", { name: "全部仿真" });
  expect(simulation.disabled).toBe(false);
  fireEvent.click(simulation);
  expect(setSimulationAll).toHaveBeenCalledWith(true);
});

it("有的仿真有的实机要写出来，弹层里看得到是哪台", () => {
  runtime.list = [plc(1, { simulation: true }), plc(2)];
  expect(open().textContent).toBe("正常· 部分仿真");
  expect(within(screen.getByRole("dialog")).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "主控PLC-012 台模型仿真正常", "主控PLC-022 台模型正常",
  ]);
});

it("多于 8 台时圆点换成正常台数；没有主控时说明先配置", () => {
  runtime.list = [...Array.from({ length: 9 }, (_, index) => plc(index + 1)), offline(10)];
  expect(open().textContent).toBe("9/10PLC-10 离线");
  cleanup();
  runtime.list = [];
  expect(open().textContent).toBe("未配置");
  expect(screen.getByText("暂无主控，请先完成工程配置")).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});
