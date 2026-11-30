// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetWriteCommand } from "@shared/asset/commands";
import type { AssetDetail } from "@shared/asset/types";
import type { CppAckResult } from "@shared/csocket/types";
import { AssetManagementDialog } from "../src/app/pages/console/components/asset-management/asset-management-dialog";

const id = 65535;
const device = { deviceId: id, addedAt: 1000, addedBy: "管理员", lastProject: "A 工程" };
const stat = { day: "2026-10-01", runMs: 12000, actionCount: 3, distanceKm: 0.5, weightAvg: 10, weightMax: 21, loadAvg: 25, loadMax: null, updatedAt: 1000 };
const alarm = { id: 35, alarmCode: 101, message: "驱动过载", projectName: "A 工程", triggeredAt: 1000, recoveredAt: 2000 };
function setup(initiallyManaged = true) {
  let managed = initiallyManaged;
  const detail: AssetDetail = {
    device, dailyStats: [stat],
    projects: [{ projectName: "A 工程", motorId: 9, firstSeenAt: 1000, lastSeenAt: 2000 }],
    alarms: [alarm], remarks: [],
  };
  const api = {
    candidates: vi.fn(async () => managed ? [] : [id]),
    list: vi.fn(async ({ keyword = "" } = {}) =>
      managed && (String(id).includes(keyword) || device.lastProject.includes(keyword)) ? [device] : []),
    detail: vi.fn(async (deviceId) => managed && deviceId === id ? structuredClone(detail) : null),
  };
  const assetWrite = vi.fn(async (command: AssetWriteCommand): Promise<CppAckResult> => {
    if (command.type === "deviceAdd") managed = true;
    if (command.type === "deviceEdit") managed = false;
    if (command.type === "remarkAdd") detail.remarks = [{
      id: 61, content: command.content, alarmId: command.alarmId ?? null,
      createdAt: 2500, createdBy: "用户", updatedAt: 2500, updatedBy: "用户",
    }];
    if (command.type === "remarkEdit") Object.assign(detail.remarks[0], { content: command.content, alarmId: command.alarmId });
    if (command.type === "remarkDelete") detail.remarks = [];
    return { success: true };
  });
  vi.stubGlobal("assetAPI", api);
  // 只有本地数据库读取和 C++ 写指令；没有配置轮询接口。
  vi.stubGlobal("csocketApi", { assetWrite });
  return { api, assetWrite };
}

const open = () => render(<AssetManagementDialog open onOpenChange={() => undefined} />);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name, exact: true }));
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
    expect(api.list).toHaveBeenCalledWith({ keyword: "A 工程" });
    fireEvent.change(screen.getByLabelText("起始日期"), { target: { value: "2026-10-02" } });
    expect(screen.queryByText(stat.day)).toBeNull();
    click("清除日期");
    expect(screen.getByText(stat.day)).toBeTruthy();
    click("使用工程");
    expect(screen.getByText("9")).toBeTruthy();
    click("报警记录");
    fireEvent.change(screen.getByLabelText("报警状态"), { target: { value: "active" } });
    expect(screen.queryByText(alarm.message)).toBeNull();
    fireEvent.change(screen.getByLabelText("报警状态"), { target: { value: "recovered" } });
    expect(screen.getByText(alarm.message)).toBeTruthy();
  });

  it("从恢复的报警建立备注，写失败保留草稿，保存后可修改、取消关联及删除", async () => {
    const { assetWrite } = setup();
    open(); await screen.findByText(stat.day);
    click("报警记录"); click("添加备注");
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
});
