// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coupledSetupLock, CoupledSetupLockContext } from "@/app/pages/console/hooks/coupled-setup-lock";
import type { ScannedMaster } from "@/app/pages/console/hooks/plc-runtime-types";
import type { ScanChanges } from "@/app/pages/console/hooks/scan-changes";
import { readSeenScan } from "@/app/pages/console/hooks/scan-memory";
import type { Motor, Plc } from "../config-wizard-types";
import { ScanResultDialog } from "./scan-result-dialog";

const applyScanChanges = vi.fn(async ({ newMasters }: ScanChanges) =>
  ({ ok: true, plcIds: newMasters.map((_, index) => 99 + index) }) as { ok: true; plcIds: number[] } | { ok: false; reason: string });
const scanAll = vi.fn(async () => masters);
const scanInBackground = vi.fn();
const toastSuccess = vi.hoisted(() => vi.fn());
let masters: ScannedMaster[];
let plcs: Plc[];
let motors: Motor[];
let readOnly: boolean;

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({ plcs, motors, objects: [{ id: 50, name: "升降灯架-01" }], applyScanChanges }),
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({
  usePlcRuntime: () => ({ scan: { masters, at: 1, scanning: false, error: null }, scanAll, scanInBackground }),
  reportMasterScanFailure: vi.fn(),
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "scan-test" } }) }));
vi.mock("@/app/pages/console/hooks/axis-motion", () => ({
  useSetupEditState: () => ({ readOnly, reason: readOnly ? "只读：没有「编辑工程配置」权限" : null }),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));

const plc = (id: number, ip: string): Plc => ({ id, ip, masterTypeId: "AC802_0", status: "offline" });
const motor = (id: number, plcId: number, patch: Partial<Motor> = {}): Motor => ({
  id, plcId, productModel: "YZ_AXIS_HOIST_500KG", busNo: 0, axisType: 0, nodeAddress: null, discoveryId: null,
  selected: true, controlledObjectId: null, axisKey: null, params: {}, ...patch,
});
const hoists = (count: number, busNo = 0) =>
  Array.from({ length: count }, (_, slaveNo) => ({ busNo, slaveNo, gourdNo: 253 }));

const onClose = vi.fn();
const show = (coupled = new Set<number>()) => render(
  <CoupledSetupLockContext.Provider value={coupledSetupLock(coupled, motors)}>
    <ScanResultDialog open onClose={onClose} />
  </CoupledSetupLockContext.Provider>,
);
const card = (name: string) => within(screen.getByRole("region", { name }));
const apply = () => screen.getByRole<HTMLButtonElement>("button", { name: /^应用/ });
const applied = async () => {
  await act(async () => { fireEvent.click(apply()); });
  return applyScanChanges.mock.calls.at(-1)![0];
};

beforeEach(() => {
  window.localStorage.clear();
  for (const mock of [applyScanChanges, scanAll, scanInBackground, toastSuccess, onClose]) mock.mockClear();
  readOnly = false;
  plcs = [plc(1, "192.168.1.30"), plc(2, "192.168.1.31")];
  motors = [motor(10, 1), motor(11, 1, { controlledObjectId: 50, axisKey: "0" }), motor(20, 2)];
  masters = [
    { ip: "192.168.1.30", plcModel: 4, axis: hoists(2) },
    { ip: "192.168.1.31", plcModel: 4, axis: hoists(1) },
  ];
});
afterEach(cleanup);

describe("扫描结果", () => {
  it("只列不一样的：对上的主控不出现，只在标题里合成一句", () => {
    masters[0]!.axis = hoists(6);
    show();
    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(card("主控PLC-01").getByText("多 4 台")).toBeTruthy();
    expect(card("主控PLC-01").getByText("C-3 ~ C-6")).toBeTruthy();
    expect(screen.getByText("其余 1 台主控、3 台电机都对上了")).toBeTruthy();
    // 多出来的默认不加入，没有要应用的
    expect(apply().disabled).toBe(true);
  });

  it("新主控默认全部加入，每个口可以少加几台；一次应用后重新扫描", async () => {
    masters.push({ ip: "192.168.1.40", plcModel: 4, axis: [...hoists(12), ...hoists(3, 1)] });
    show();
    const added = card("新主控 192.168.1.40");
    fireEvent.mouseDown(added.getAllByRole("button", { name: "减少" })[1]!);
    expect(apply().textContent).toBe("应用 1 项");
    const { newMasters } = await applied();
    expect(newMasters).toMatchObject([{ ip: "192.168.1.40", plcModel: 4 }]);
    expect(newMasters[0]!.axes.filter(({ busNo }) => busNo === 0)).toHaveLength(12);
    expect(newMasters[0]!.axes.filter(({ busNo }) => busNo === 1)).toHaveLength(2);
    expect(toastSuccess).toHaveBeenCalledWith("已加入 1 台主控、14 台电机");
    expect(onClose).toHaveBeenCalledOnce();
    expect(scanInBackground).toHaveBeenCalledOnce();
    // 少加的那一台按新主控的 id 记下，不再提醒
    expect(readSeenScan("scan-test").motors).toEqual({ "99:1": 1 });
  });

  it("新主控可以替换没扫到的主控，换上后接着比对它的电机", async () => {
    masters = [{ ip: "192.168.1.30", plcModel: 4, axis: hoists(2) }, { ip: "192.168.1.88", plcModel: 4, axis: hoists(3) }];
    show();
    expect(card("主控PLC-02").getByText("没扫到")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "替换 主控PLC-02（没扫到）" }));
    expect(card("主控PLC-02").queryByText("没扫到")).toBeNull();
    expect(card("主控PLC-02").getByText("192.168.1.31 → 192.168.1.88")).toBeTruthy();
    fireEvent.click(card("主控PLC-02").getByRole("button", { name: "主控PLC-02 C 口全部加入" }));
    expect(await applied()).toMatchObject({
      newMasters: [], masters: [{ plcId: 2, ip: "192.168.1.88" }], ports: [{ plcId: 2, at: 1, add: { length: 2 } }],
    });
    expect(toastSuccess).toHaveBeenCalledWith("已加入 2 台电机，替换 1 台主控");
  });

  it("加入时可以选接在哪里，默认末尾", async () => {
    masters[0]!.axis = hoists(3);
    show();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "主控PLC-01 C 口全部加入" }));
    const where = screen.getByRole<HTMLSelectElement>("combobox", { name: "主控PLC-01 C 口接在" });
    expect([...where.options].map(({ text }) => text)).toEqual(["末尾（C-2 之后）", "C-2 之前", "C-1 之前"]);
    expect(where.value).toBe("2");
    fireEvent.change(where, { target: { value: "1" } });
    expect(card("主控PLC-01").getByText("C-2")).toBeTruthy();
    expect((await applied()).ports).toMatchObject([{ plcId: 1, busNo: 0, at: 1, add: { length: 1 } }]);
  });

  it("没扫到的默认保留，写明谁在用；删除时可以选拆掉的是哪台", async () => {
    masters[0]!.axis = hoists(1);
    show();
    expect(card("主控PLC-01").getByText("升降灯架-01 在用")).toBeTruthy();
    expect(apply().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "主控PLC-01 C 口从工程删除没扫到的电机" }));
    const which = screen.getByRole<HTMLSelectElement>("combobox", { name: "主控PLC-01 C 口拆掉的是" });
    expect([...which.options].map(({ text }) => text)).toEqual(["C-2（升降灯架-01）", "C-1"]);
    fireEvent.change(which, { target: { value: "0" } });
    expect((await applied()).ports).toEqual([{ plcId: 1, busNo: 0, at: 0, add: [], remove: [10] }]);
  });

  it("型号不同可以改成实际型号，认不出的型号不能改；已耦合的电机不能改也不能删", async () => {
    motors[0] = motor(10, 1, { productModel: "YZ_AXIS_HOIST_2000KG" });
    masters[1]!.axis = [{ busNo: 0, slaveNo: 0, gourdNo: 99 }];
    const view = show();
    expect(card("主控PLC-01").getByText("型号不同")).toBeTruthy();
    expect(card("主控PLC-02").getByText("型号未知")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "主控PLC-02 C-1 改成实际型号" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "主控PLC-01 C-1 改成实际型号" }));
    expect((await applied()).motorModels).toEqual([{ motorId: 10, productModel: "YZ_AXIS_HOIST_500KG" }]);
    view.unmount();

    motors[0] = motor(10, 1, { productModel: "YZ_AXIS_HOIST_2000KG", controlledObjectId: 50, axisKey: "1" });
    masters[0]!.axis = hoists(1);
    show(new Set([50]));
    for (const name of ["主控PLC-01 C-1 改成实际型号", "主控PLC-01 C 口从工程删除没扫到的电机"]) {
      expect(screen.getByRole<HTMLButtonElement>("checkbox", { name }).disabled).toBe(true);
    }
  });

  it("不加就关掉：没加入的记下来，工程不动", () => {
    masters[0]!.axis = hoists(6);
    masters.push({ ip: "192.168.1.40", plcModel: 4, axis: [] });
    show();
    fireEvent.click(screen.getByRole("checkbox", { name: "加入 192.168.1.40" }));
    fireEvent.click(screen.getByRole("button", { name: "暂不处理" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(applyScanChanges).not.toHaveBeenCalled();
    expect(readSeenScan("scan-test")).toMatchObject({ masters: ["192.168.1.40"], motors: { "1:0": 4 } });

    // 再打开时照旧不勾，直接关掉也还记着
    cleanup();
    show();
    expect(screen.getByRole("checkbox", { name: "加入 192.168.1.40" }).getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(screen.getByRole("button", { name: "暂不处理" }));
    expect(readSeenScan("scan-test").masters).toEqual(["192.168.1.40"]);
  });

  it("应用失败时留在弹窗里写明原因", async () => {
    masters[0]!.axis = hoists(3);
    applyScanChanges.mockResolvedValueOnce({ ok: false, reason: "正在恢复版本，无法修改工程配置" });
    show();
    fireEvent.click(screen.getByRole("button", { name: "主控PLC-01 C 口全部加入" }));
    await applied();
    expect(screen.getByRole("alert").textContent).toBe("正在恢复版本，无法修改工程配置");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("在弹窗里重新扫描，修好一处就少一条，都对上时直接写明", () => {
    masters[0]!.axis = hoists(1);
    const view = show();
    fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
    expect(scanAll).toHaveBeenCalledOnce();
    masters = [{ ip: "192.168.1.30", plcModel: 4, axis: hoists(2) }, masters[1]!];
    view.rerender(<ScanResultDialog open onClose={onClose} />);
    expect(screen.getByText("2 台主控、3 台电机都对上了")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^应用/ })).toBeNull();
  });

  it("只读时只能看，关掉也不记", () => {
    readOnly = true;
    masters[0]!.axis = hoists(6);
    show();
    expect(screen.getByText("多 4 台")).toBeTruthy();
    expect(screen.getByText("只读：没有「编辑工程配置」权限")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /全部加入|^应用|增加/ })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "关闭" }).at(-1)!);
    expect(readSeenScan("scan-test").motors).toEqual({});
  });
});
