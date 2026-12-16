// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetWriteCommand } from "@shared/asset/commands";
import type { AssetAlarm, AssetDailyStat, AssetDevice, AssetProject, AssetReadAPI, AssetRemark } from "@shared/asset/types";
import type { CppAckResult } from "@shared/csocket/types";
import { AssetManagementDialog } from "../src/app/pages/console/components/asset-management/asset-management-dialog";

const id = 65535;
const device = { deviceId: id, addedAt: 1000, addedBy: "管理员", lastProject: "A 工程" };
const stat = { day: "2026-10-01", runMs: 12000, actionCount: 3, distanceKm: 0.5, weightAvg: 10, weightMax: 21, loadAvg: 25, loadMax: null, updatedAt: 1000 };
const alarm = { id: 35, alarmCode: 101, message: "驱动过载", projectName: "A 工程", triggeredAt: 1000, recoveredAt: 2000 };
const project = { projectName: "A 工程", motorId: 9, firstSeenAt: 1000, lastSeenAt: 2000 };
const remark = { id: 61, content: "已处理", alarmId: null, createdAt: 2500, createdBy: "用户", updatedAt: 2500, updatedBy: "用户" };

function pageOf<T>(rows: T[], requestedPage = 1) {
  const page = Math.max(1, Math.min(requestedPage, Math.ceil(rows.length / 50)));
  return { rows: rows.slice((page - 1) * 50, page * 50), total: rows.length, page };
}

type Seed = {
  devices?: AssetDevice[];
  candidates?: number[];
  stats?: AssetDailyStat[];
  projects?: AssetProject[];
  alarms?: AssetAlarm[];
  remarks?: Omit<AssetRemark, "alarm">[];
};

function setup(initiallyManaged = true, seed: Seed = {}) {
  const devices = new Map((seed.devices ?? (initiallyManaged ? [device] : [])).map((row) => [row.deviceId, row]));
  const candidates = new Set(seed.candidates ?? [id]);
  const stats = seed.stats ?? [stat];
  const alarms = seed.alarms ?? [alarm];
  let remarks = seed.remarks ?? [];
  const api = {
    candidates: vi.fn(async ({ page = 1 } = {}) => pageOf([...candidates].filter((key) => !devices.has(key)), page)),
    list: vi.fn(async ({ keyword = "", page = 1, focusDeviceId }: { keyword?: string; page?: number; focusDeviceId?: number } = {}) => {
      const rows = [...devices.values()].filter((row) =>
        String(row.deviceId).includes(keyword) || row.lastProject?.includes(keyword)).sort((a, b) => a.deviceId - b.deviceId);
      const focusIndex = rows.findIndex((row) => row.deviceId === focusDeviceId);
      return pageOf(rows, focusIndex < 0 ? page : Math.floor(focusIndex / 50) + 1);
    }),
    detail: vi.fn(async (deviceId: number) => devices.get(deviceId) ?? null),
    projects: vi.fn(async (_id: number, { page = 1 } = {}) => pageOf(seed.projects ?? [project], page)),
    dailyStats: vi.fn(async (_id: number, { page = 1, from = "", to = "" } = {}) => {
      const filtered = stats.filter(({ day }) => (!from || day >= from) && (!to || day <= to));
      return { ...pageOf(filtered, page), totals: {
        runMs: filtered.reduce((sum, row) => sum + row.runMs, 0),
        actions: filtered.reduce((sum, row) => sum + row.actionCount, 0),
        distance: filtered.reduce((sum, row) => sum + row.distanceKm, 0),
      } };
    }),
    alarms: vi.fn(async (_id: number, { page = 1, state = "" } = {}) =>
      pageOf(alarms.filter((row) => !state || (row.recoveredAt === null ? "active" : "recovered") === state), page)),
    remarks: vi.fn(async (_id: number, { page = 1 } = {}) => {
      const result = pageOf(remarks, page);
      return { ...result, rows: result.rows.map((row) => ({ ...row, alarm: alarms.find((alarm) => alarm.id === row.alarmId) ?? null })) };
    }),
  } satisfies AssetReadAPI;
  const assetWrite = vi.fn(async (command: AssetWriteCommand): Promise<CppAckResult> => {
    if (command.type === "deviceAdd") devices.set(command.deviceId, { ...device, deviceId: command.deviceId });
    if (command.type === "deviceEdit") devices.delete(command.deviceId);
    if (command.type === "remarkAdd") remarks.unshift({ ...remark, content: command.content, alarmId: command.alarmId ?? null });
    if (command.type === "remarkEdit") remarks = remarks.map((row) => row.id === command.remarkId
      ? { ...row, content: command.content, alarmId: command.alarmId ?? null } : row);
    if (command.type === "remarkDelete") remarks = remarks.filter((row) => row.id !== command.remarkId);
    return { success: true };
  });
  vi.stubGlobal("assetAPI", api);
  // 只有本地数据库读取和 C++ 写指令；没有配置轮询接口。
  vi.stubGlobal("csocketApi", { assetWrite });
  return { api, assetWrite };
}

const open = () => render(<AssetManagementDialog open onOpenChange={() => undefined} />);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name, exact: true }));
const nextPage = (label: string) => fireEvent.click(
  within(screen.getByRole("navigation", { name: label + "分页" })).getByRole("button", { name: "下一页" }),
);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("设备资产管理", () => {
  it("无需轮询，从数据库选取 HoistId 加入设备，移出隐藏，重新加入可查看历史", async () => {
    const { api, assetWrite } = setup(false);
    open();
    await screen.findByText("暂无已登记设备");
    click("添加设备");
    const discovery = screen.getByLabelText("有历史记录的未登记设备");
    await waitFor(() => expect((discovery as HTMLSelectElement).options).toHaveLength(2));
    expect(api.candidates).toHaveBeenCalledOnce();
    const options = [...(discovery as HTMLSelectElement).options];
    expect(options.map((option) => option.value)).toEqual(["", String(id)]);
    fireEvent.change(discovery, { target: { value: String(id) } });
    click("加入资产管理");
    await screen.findByText(stat.day);
    expect(assetWrite).toHaveBeenCalledWith({ type: "deviceAdd", deviceId: id });
    expect(screen.getByText(stat.day)).toBeTruthy();

    click("移出设备"); click("确认移出");
    await screen.findByText("暂无已登记设备");
    expect(screen.queryByText(stat.day)).toBeNull();
    expect(assetWrite).toHaveBeenCalledWith({ type: "deviceEdit", deviceId: id });
    click("添加设备");
    fireEvent.change(screen.getByLabelText("设备 ID（HoistId）"), { target: { value: String(id) } });
    click("加入资产管理");
    expect(await screen.findByText(stat.day)).toBeTruthy();
  });

  it("按工程/设备筛选列表，可筛选日统计并查看工程、已恢复报警", async () => {
    const { api } = setup();
    open(); await screen.findByText(stat.day);
    const filter = screen.getByRole("searchbox");
    fireEvent.change(filter, { target: { value: "不存在" } });
    await screen.findByText("没有匹配的设备");
    expect(screen.queryByText(stat.day)).toBeNull();
    fireEvent.change(filter, { target: { value: "A 工程" } });
    await screen.findByText(stat.day);
    expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ keyword: "A 工程" }));
    fireEvent.change(screen.getByLabelText("起始日期"), { target: { value: "2026-10-02" } });
    expect(await screen.findByText("所选日期内暂无运行统计")).toBeTruthy();
    click("清除日期");
    expect(await screen.findByText(stat.day)).toBeTruthy();
    click("使用工程");
    expect(await screen.findByText("9")).toBeTruthy();
    click("报警记录");
    fireEvent.change(screen.getByLabelText("报警状态"), { target: { value: "active" } });
    expect(await screen.findByText("没有符合条件的报警")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("报警状态"), { target: { value: "recovered" } });
    expect(await screen.findByText(alarm.message)).toBeTruthy();
  });

  it("从恢复的报警建立备注，写失败保留草稿，保存后可修改、取消关联及删除", async () => {
    const { assetWrite } = setup();
    open(); await screen.findByText(stat.day);
    click("报警记录"); await screen.findByText(alarm.message); click("添加备注");
    expect((screen.getByLabelText("关联报警") as HTMLSelectElement).value).toBe("35");
    const content = "钢丝绳松弛，重新张紧后复位";
    fireEvent.change(screen.getByLabelText("备注正文"), { target: { value: " " + content + " " } });
    assetWrite.mockResolvedValueOnce({ success: false, message: "数据库忙" });
    click("保存备注");
    await screen.findByRole("alert");
    expect(screen.getByText("数据库忙")).toBeTruthy();
    expect((screen.getByLabelText("备注正文") as HTMLTextAreaElement).value.trim()).toBe(content);
    click("保存备注");
    await screen.findByText(content);
    expect(assetWrite).toHaveBeenLastCalledWith({ type: "remarkAdd", deviceId: id, content, alarmId: 35 });
    click("编辑");
    fireEvent.change(screen.getByLabelText("备注正文"), { target: { value: "已更换钢丝绳" } });
    fireEvent.change(screen.getByLabelText("关联报警"), { target: { value: "" } });
    click("保存备注");
    await waitFor(() => expect(screen.queryByLabelText("备注正文")).toBeNull());
    expect(await screen.findByText("已更换钢丝绳")).toBeTruthy();
    expect(assetWrite).toHaveBeenLastCalledWith({ type: "remarkEdit", remarkId: 61, content: "已更换钢丝绳", alarmId: null });
    click("删除"); click("确认删除备注");
    await screen.findByText("暂无设备备注");
    expect(assetWrite).toHaveBeenLastCalledWith({ type: "remarkDelete", remarkId: 61 });
  });

  it("读候选失败时可手动登记，写入等待应答时不能重复提交", async () => {
    const { api, assetWrite } = setup(false);
    api.candidates.mockRejectedValueOnce(new Error("设备候选读取失败"));
    open(); await screen.findByText("暂无已登记设备");
    click("添加设备");
    expect(await screen.findByText("设备候选读取失败")).toBeTruthy();
    const input = screen.getByLabelText("设备 ID（HoistId）") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "0" } });
    expect((screen.getByRole("button", { name: "加入资产管理" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: String(id) } });
    let finish!: (ack: CppAckResult) => void;
    assetWrite.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    click("加入资产管理"); fireEvent.submit(input.form!);
    expect(assetWrite).toHaveBeenCalledTimes(1);
    await act(async () => finish({ success: false, message: "连接已断开" }));
    expect(await screen.findByText("连接已断开")).toBeTruthy();
  });

  it("运行统计只读取当前标签和当前页，日期筛选回第一页，恰好 50 条时隐藏页码", async () => {
    const stats = Array.from({ length: 51 }, (_, i) => ({
      ...stat, day: new Date(Date.UTC(2026, 9, 1 - i)).toISOString().slice(0, 10),
    }));
    const { api } = setup(true, { stats });
    open();
    await screen.findByText(stats[0].day);
    expect(screen.getAllByRole("row")).toHaveLength(51); // 表头与 50 条记录
    expect(screen.queryByText(stats[50].day)).toBeNull();
    const expectAllTotals = () => {
      expect(screen.getByText("00:10:12")).toBeTruthy();
      expect(screen.getByText("153")).toBeTruthy();
      expect(screen.getByText("25.5 km")).toBeTruthy();
    };
    expectAllTotals();
    expect(api.projects).not.toHaveBeenCalled();
    expect(api.alarms).not.toHaveBeenCalled();
    expect(api.remarks).not.toHaveBeenCalled();
    nextPage("运行统计");
    expect(await screen.findByText(stats[50].day)).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(api.dailyStats).toHaveBeenLastCalledWith(id, expect.objectContaining({ page: 2 }));
    expectAllTotals();
    fireEvent.change(screen.getByLabelText("起始日期"), { target: { value: stats[49].day } });
    await screen.findByText(stats[0].day);
    expect(screen.getAllByRole("row")).toHaveLength(51);
    expect(screen.queryByRole("navigation", { name: "运行统计分页" })).toBeNull();
    expect(api.dailyStats).toHaveBeenLastCalledWith(id, expect.objectContaining({ page: 1, from: stats[49].day }));
    expect(screen.getByText("00:10:00")).toBeTruthy();
    expect(screen.getByText("150")).toBeTruthy();
    expect(screen.getByText("25 km")).toBeTruthy();
  });

  it("使用工程和报警分别按页读取，从第二页的报警创建备注时保留所选关联", async () => {
    const projects = Array.from({ length: 51 }, (_, i) => ({ ...project, projectName: "使用工程-" + i }));
    const alarms = Array.from({ length: 51 }, (_, i) => ({ ...alarm, id: i + 1, alarmCode: 100 + i, message: "报警记录-" + i }));
    const { api, assetWrite } = setup(true, { projects, alarms });
    open(); await screen.findByText(stat.day);
    click("使用工程"); await screen.findByText(projects[0].projectName);
    nextPage("使用工程");
    expect(await screen.findByText(projects[50].projectName)).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(api.projects).toHaveBeenLastCalledWith(id, { page: 2 });
    click("报警记录"); await screen.findByText(alarms[0].message);
    expect(screen.queryByText(alarms[50].message)).toBeNull();
    nextPage("报警记录"); await screen.findByText(alarms[50].message);
    expect(api.alarms).toHaveBeenLastCalledWith(id, expect.objectContaining({ page: 2 }));
    click("添加备注");
    const selector = await screen.findByLabelText("关联报警") as HTMLSelectElement;
    await waitFor(() => expect(selector.value).toBe(String(alarms[50].id)));
    fireEvent.change(screen.getByLabelText("备注正文"), { target: { value: "第二页报警已处理" } });
    click("保存备注");
    expect(await screen.findByText("第二页报警已处理")).toBeTruthy();
    expect(assetWrite).toHaveBeenLastCalledWith({
      type: "remarkAdd", deviceId: id, alarmId: alarms[50].id, content: "第二页报警已处理",
    });
    click("编辑");
    expect((screen.getByLabelText("关联报警") as HTMLSelectElement).value).toBe(String(alarms[50].id));
  });

  it("删除末页最后一条备注后回到有效页", async () => {
    const remarks = Array.from({ length: 51 }, (_, i) => ({ ...remark, id: i + 1, content: "设备备注-" + i }));
    const { assetWrite } = setup(true, { remarks });
    open(); await screen.findByText(stat.day);
    click("设备备注"); await screen.findByText(remarks[0].content);
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
    nextPage("设备备注"); await screen.findByText(remarks[50].content);
    click("删除"); click("确认删除备注");
    await screen.findByText(remarks[0].content);
    expect(assetWrite).toHaveBeenLastCalledWith({ type: "remarkDelete", remarkId: 51 });
    expect(screen.queryByRole("navigation", { name: "设备备注分页" })).toBeNull();
    expect(screen.queryByText(remarks[50].content)).toBeNull();
  });

  it("已登记列表和候选列表也限制在 50 条，加入后定位到新设备所在的页", async () => {
    const devices = Array.from({ length: 51 }, (_, i) => ({ ...device, deviceId: i + 1 }));
    const candidates = Array.from({ length: 51 }, (_, i) => i + 101);
    const { api, assetWrite } = setup(true, { devices, candidates });
    open(); await screen.findByText(stat.day);
    expect(screen.getAllByRole("button", { name: /^查看设备 / })).toHaveLength(50);
    nextPage("已登记设备"); await screen.findByRole("button", { name: "查看设备 51" });
    expect(screen.getAllByRole("button", { name: /^查看设备 / })).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "A 工程" } });
    await screen.findByRole("button", { name: "查看设备 1" });
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, keyword: "A 工程" }));
    click("添加设备");
    const select = screen.getByLabelText("有历史记录的未登记设备") as HTMLSelectElement;
    await waitFor(() => expect(select.options).toHaveLength(51));
    const candidatePage = within(screen.getByRole("navigation", { name: "候选设备分页" })).getByRole("spinbutton");
    fireEvent.change(candidatePage, { target: { value: "2" } });
    fireEvent.keyDown(candidatePage, { key: "Enter" });
    await waitFor(() => expect([...select.options].map((option) => option.value)).toEqual(["", "151"]));
    expect(assetWrite).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "151" } });
    click("加入资产管理");
    expect(await screen.findByRole("heading", { name: "设备 151" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看设备 151" }).getAttribute("aria-pressed")).toBe("true");
  });
});
