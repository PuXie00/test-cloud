// @vitest-environment jsdom
/**
 * 三台主控：PLC-01 带模型 1、2，PLC-02 带模型 3，PLC-03 带模型 4。
 * 准备、GO、任务卡、推子槽都用真实代码，只替换遥测、主控会话和下发接口。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import type { ControlledObjectConfig, ProjectDocument } from "@/app/project/project-document-types";
import { ProjectContext } from "@/app/project/project-provider";
import { ConsoleModeProvider } from "../../hooks/use-console-mode";
import type { DeviceSessions, PlcSession } from "../../hooks/plc-sessions";
import { testSessions } from "../../hooks/plc-sessions.fixture";
import type { PageItems } from "../../hooks/program-context";
import { sequenceReadyFingerprint } from "../../hooks/sequence-execution";
import { useExecCards } from "../../hooks/use-exec-cards";
import { ExecutorSlotsProvider } from "../../hooks/use-executor-slots";
import { ProjectExecCardsProvider } from "../../project-exec-cards-provider";
import { motionProgramToProgram } from "../program-panel/resolve-program-motion";

const DEVICES = { 1: [1, 2], 2: [3], 3: [4] };
type Model = { h: number; status?: number; live?: boolean };

const mocks = vi.hoisted(() => ({
  toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
  document: null as unknown as ProjectDocument,
  live: { snapshots: [] as unknown[] },
  plc: null as unknown as DeviceSessions,
  select: (_channel: number, _entry: string) => {},
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "p", document: mocks.document } }) }));
vi.mock("../../hooks/plc-runtime-provider", () => ({ usePlcSessions: () => mocks.plc, useTelemetryListening: () => mocks.plc.online }));
vi.mock("../../hooks/use-controlled-objects", () => {
  const value = () => ({
    snapshots: mocks.live.snapshots, motorSnapshots: [],
    getById: (id: number) => (mocks.live.snapshots as { descriptor: { id: number } }[]).find((item) => item.descriptor.id === id),
  });
  return { useControlledObjects: value, useOptionalControlledObjects: value };
});
vi.mock("../../hooks/use-edit-sequence", () => ({ useEditSequence: () => null }));
vi.mock("../action-builder/use-action-builder", () => ({ useActionBuilder: () => ({ draftSequenceIds: new Set() }) }));
vi.mock("../../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => ({ sequenceId: null, togglePreview: vi.fn(), startPreview: vi.fn(), stopPreview: vi.fn() }),
}));
vi.mock("../../hooks/use-program", () => ({
  useProgram: () => ({
    program: { id: "a", name: "节目", chapters: [{ id: "ch", name: "第一章", items: [] }] },
    currentChapterId: "ch", setCurrentChapter: vi.fn(), moveItemToChannel: vi.fn(),
    selectChannelEntry: (_chapter: string, channel: number, entry: string) => mocks.select(channel, entry),
  }),
}));

import { ExecArea } from "./exec-area";

const objectOf = (id: number): ControlledObjectConfig => ({
  id, name: `灯架-0${id}`, controlType: 2, enabledVirtualAxes: ["v1"], shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 }, dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 }, centerOffset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
  color: "#869398", pulleyDistance: 0, modelRunDirection: 1, driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
  maxAxisVelocity: 400, motionParams: { h: { ...MOTION_DEFAULTS.move, maxAngle: 8000 } }, params: {},
});
const pose = (objectId: number, atMs: number, v1: number): TimelineBlock =>
  ({ id: `${objectId}-${atMs}`, kind: "pose", objectId, atMs, pose: { v1 } });
const START = 100;
const END = 900;
const TOTAL_MS = 20_000;
const sequence = (id: number, name: string, blocks: TimelineBlock[], forced: boolean): ActionSequenceConfig =>
  ({ id, name, trajectoryMode: forced, blocks, segments: [] });

type Setup = { forced?: boolean; safeGroup?: boolean; members?: number[]; singleFrame?: boolean };
/** F1：开幕（四台一起，100 → 900）→ 收幕（900 → 100）；F2：左侧（只有 1、2） */
const setup = ({ forced = false, safeGroup = false, members = [1, 2, 3, 4], singleFrame = false }: Setup = {}) => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [1, 2, 3, 4].map(objectOf);
  const move = (ids: number[], from: number, to: number) => ids.flatMap((id) =>
    singleFrame ? [pose(id, id * 1000, to)] : [pose(id, 0, from), pose(id, TOTAL_MS, to)]);
  document.motion.actionSequences = [
    sequence(21, "开幕", move(members, START, END), forced),
    sequence(22, "收幕", move(members, END, START), forced),
    sequence(23, "左侧", move([1, 2], START, END), forced),
  ];
  const item = (refId: number, entryId: string, channelIndex: number) => ({
    kind: "sequence" as const, refId, entryId, channelIndex, runOptions: { safeGroup },
  });
  document.motion.programs = [{ id: "a", name: "节目", chapters: [{
    id: "ch", name: "第一章", items: [item(21, "open", 0), item(22, "close", 0), item(23, "left", 1)],
  }] }];
  mocks.document = document;
};

let sendReport: ((message: unknown) => void) | null = null;
const ok = () => vi.fn(async (_items: unknown[]) => ({ success: true, data: [] as unknown[] }));
const api = {
  actionReady: ok(), actionGo: ok(), actionStop: ok(), actionCancelPrepare: ok(), actionSpeedScale: ok(),
  moveTargetModel: ok(), stopModel: ok(),
  onReadActionRun: (listener: (message: unknown) => void) => {
    sendReport = listener;
    return () => { sendReport = null; };
  },
};
const report = (runTime: number, actionId = 21) => act(() => sendReport?.({
  success: true, data: [{ actionId, state: 4, runTime, loopCount: 1, loopCountSet: 1 }],
}));

let update: (change: Record<number, Partial<Model>>, usable?: Record<number, Partial<PlcSession>>) => void = () => {};
let cards: ReturnType<typeof useExecCards>;
const CardsProbe = () => { cards = useExecCards(); return null; };

const ALL = { 1: {}, 2: {}, 3: {} };
const sessionsFor = (usable: Record<number, Partial<PlcSession>>) =>
  testSessions(DEVICES, usable, [1, 2, 3].filter((id) => !(id in usable)));

const Stage = () => {
  const [models, setModels] = useState<Record<number, Model>>({ 1: { h: START }, 2: { h: START }, 3: { h: START }, 4: { h: START } });
  const [selected, setSelected] = useState<Record<number, string>>({});
  mocks.select = (channel, entry) => setSelected((current) => ({ ...current, [channel]: entry }));
  update = (change, usable) => act(() => {
    if (usable) mocks.plc = sessionsFor(usable);
    setModels((current) => Object.fromEntries(Object.entries(current).map(([id, model]) => [id, { ...model, ...change[Number(id)] }])));
  });
  const snapshots = useMemo(() => Object.entries(models).map(([id, { h, status = 16, live = true }]) => ({
    descriptor: { id: Number(id), name: `灯架-0${id}`, dimensions: [], status: status === 17 ? "running" : "ready" },
    live, modelStatus: live ? status : null, positions: live ? { h } : null,
  })), [models]);
  mocks.live.snapshots = snapshots;
  const { document } = mocks;
  const pageItems = useMemo((): PageItems => ({
    chapterId: "ch", startIndex: 0, sequences: motionProgramToProgram(document.motion)!.chapters[0]!.items, selectedEntries: selected,
  }), [document, selected]);
  const fingerprints = useMemo(() =>
    Object.fromEntries(document.motion.actionSequences.map((item) => [item.id, sequenceReadyFingerprint(item)])), [document]);
  return (
    <ProjectContext.Provider value={{ currentProject: { document } } as never}>
      <ConsoleModeProvider>
        <ExecutorSlotsProvider pageItems={pageItems} sequenceFingerprints={fingerprints}>
          <ProjectExecCardsProvider><ExecArea /><CardsProbe /></ProjectExecCardsProvider>
        </ExecutorSlotsProvider>
      </ConsoleModeProvider>
    </ProjectContext.Provider>
  );
};

/** PLC-02 离线：模型 3 没有遥测 */
const plc2Offline = () => update({ 3: { live: false } }, { 1: {}, 3: {} });
const plc2Back = (change: Partial<Model> = {}) => update({ 3: { live: true, ...change } }, { ...ALL, 2: { id: 20 } });
/** 模型 3 报警：主控在线 */
const model3Alarm = () => update({ 3: { status: 171 } });

const strip = (label = "F1") => screen.getByRole("group", { name: label });
const key = (name: string, label = "F1") => within(strip(label)).queryByRole<HTMLButtonElement>("button", { name: `${label} ${name}` });
const press = async (name: string, label = "F1") => {
  await waitFor(() => expect(key(name, label)?.disabled).toBe(false));
  await act(async () => { fireEvent.click(key(name, label)!); });
};
const prepare = async (label = "F1") => {
  await press("准备", label);
  await waitFor(() => expect(key("GO", label)).toBeTruthy());
};
const open = () => { render(<Stage />); };
/** 准备报文里带的模型 */
const readied = (call = 0) => {
  const item = (api.actionReady.mock.calls[call]![0] as { modelList?: { deviceId: number }[]; timelineList?: { modelId: number }[] }[])[0]!;
  return [...new Set([...(item.modelList ?? []).map((row) => row.deviceId), ...(item.timelineList ?? []).map((row) => row.modelId)])].sort();
};
/** 准备时带给 C++ 的安全组开关 */
const safeGroupSent = () => (api.actionReady.mock.calls[0]![0] as { safeGroup: number }[])[0]!.safeGroup;
const devicesOf = (send: { mock: { calls: unknown[][] } }, call = 0) =>
  (send.mock.calls[call]![0] as { deviceId: number[] }[])[0]!.deviceId;
const absence = (label = "F1") => /缺 \d+ 台/.exec(strip(label).textContent ?? "")?.[0] ?? null;
const listed = async (label = "F1") => {
  await act(async () => { fireEvent.click(within(strip(label)).getByRole("button", { name: `${label} 通道选项` })); });
  return within(screen.getByRole("list", { name: "这次不参加的模型" })).getAllByRole("listitem").map((row) => row.textContent);
};
const lastWarning = () => mocks.toast.warning.mock.lastCall?.[0];

beforeEach(() => {
  setup();
  mocks.plc = sessionsFor(ALL);
  vi.stubGlobal("csocketApi", api);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe.each([["非强制", false], ["强制", true]])("%s：安全组关着", (_name, forced) => {
  beforeEach(() => setup({ forced }));

  it.each([
    ["离线", plc2Offline, "灯架-03离线"], ["报警", model3Alarm, "灯架-03报警（超行程）"],
  ])("一台%s：准备、GO 都不带它，其余照常，槽上写明缺几台、是哪台", async (_reason, happen, row) => {
    open();
    expect(absence()).toBeNull();
    happen();
    expect(absence()).toBe("缺 1 台");
    await prepare();
    expect(readied()).toEqual([1, 2, 4]);
    expect(safeGroupSent()).toBe(0);
    expect(mocks.toast.warning).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(absence()).toBe("缺 1 台");
    await press("GO");
    expect(devicesOf(api.actionGo)).toEqual([1, 2, 4]);
    report(1000);
    expect(cards.cards[0]).toMatchObject({ sequenceHandle: { deviceId: [1, 2, 4] }, totalMs: TOTAL_MS });
    expect(absence()).toBe("缺 1 台");
    // 用不到这台的动作不受影响
    expect(absence("F2")).toBeNull();
    expect(await listed()).toEqual([row]);
  });

  it("待 GO 时掉一台：不重新准备，仍是待 GO，按 GO 不带它", async () => {
    open();
    await prepare();
    expect(readied()).toEqual([1, 2, 3, 4]);
    plc2Offline();
    expect(key("GO")?.disabled).toBe(false);
    expect(absence()).toBe("缺 1 台");
    await press("GO");
    expect(api.actionReady).toHaveBeenCalledOnce();
    expect(api.actionGo).toHaveBeenCalledOnce();
    expect(devicesOf(api.actionGo)).toEqual([1, 2, 4]);
    // 非强制的帧表里还有它，恢复后可能收到后面的指令，仍算占用
    report(1000);
    expect(cards.cards[0]!.sequenceHandle!.deviceId).toEqual(forced ? [1, 2, 4] : [1, 2, 3, 4]);
    expect(mocks.toast.warning).not.toHaveBeenCalled();
  });

  it("待 GO 时掉线又连上：还停在原处，照样跟着走", async () => {
    open();
    await prepare();
    plc2Offline();
    plc2Back();
    expect(absence()).toBeNull();
    await press("GO");
    expect(api.actionReady).toHaveBeenCalledOnce();
    expect(devicesOf(api.actionGo)).toEqual([1, 2, 3, 4]);
  });

  it("准备时没带上的恢复后不加入，写「未参加」；重新准备才带上", async () => {
    open();
    plc2Offline();
    await prepare();
    plc2Back({ h: 500 });
    expect(absence()).toBe("缺 1 台");
    expect(await listed()).toEqual(["灯架-03未参加"]);
    await press("GO");
    expect(devicesOf(api.actionGo)).toEqual([1, 2, 4]);
    // 运行中也不加入，不占用
    report(1000);
    expect(absence()).toBe("缺 1 台");
    expect(cards.occupancyOf(3)).toBeNull();
    expect(cards.occupancyOf(1)).toMatchObject({ actionName: "开幕" });
  });

  it("运行中掉一台：其余走完正常结束，C 键能接下一条，完成记录里没有它", async () => {
    open();
    await prepare();
    await press("GO");
    update({ 1: { h: 500, status: 17 }, 2: { h: 500, status: 17 }, 3: { h: 500, status: 17 }, 4: { h: 500, status: 17 } });
    report(10_000);
    plc2Offline();
    expect(absence()).toBe("缺 1 台");
    expect(api.actionStop).not.toHaveBeenCalled();
    report(TOTAL_MS);
    update({ 1: { h: END, status: 16 }, 2: { h: END, status: 16 }, 4: { h: END, status: 16 } });
    await waitFor(() => expect(key("过渡到下一条")).toBeTruthy(), { timeout: 3000 });
    expect([...cards.completedByItem.values()]).toEqual([expect.objectContaining({ sequenceId: 21, deviceIds: [1, 2, 4] })]);
    expect(mocks.toast.error).not.toHaveBeenCalled();

    // 过渡只带在线的，到位后准备下一条
    await press("过渡到下一条");
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(2));
    expect(readied(1)).toEqual([1, 2, 4]);
  });

  it("运行中掉线的又回来：写「中途离线」，不算完成；停在别处，C 键过渡前要先确认", async () => {
    open();
    await prepare();
    await press("GO");
    report(10_000);
    plc2Offline();
    plc2Back({ h: 500 });
    expect(await listed()).toEqual(["灯架-03中途离线"]);
    update({ 1: { h: END }, 2: { h: END }, 4: { h: END } });
    report(TOTAL_MS);
    await waitFor(() => expect(key("过渡到下一条")).toBeTruthy(), { timeout: 3000 });
    expect([...cards.completedByItem.values()][0]).toMatchObject({ deviceIds: [1, 2, 4] });
    await press("过渡到下一条");
    expect(screen.getByRole("alertdialog").textContent).toContain("按默认速度和加减速度");
    expect(api.moveTargetModel).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "按当前位置过渡" })); });
    await waitFor(() => expect(api.moveTargetModel).toHaveBeenCalledOnce());
    expect((api.moveTargetModel.mock.calls[0]![0] as { deviceId: number; hTargetPosition: number }[]).map((row) => [row.deviceId, row.hTargetPosition]))
      .toEqual([[3, END]]);
  });

  it("过渡中掉一台：其余到位就准备下一条，不带它", async () => {
    open();
    await prepare();
    await press("GO");
    update({ 1: { h: END }, 2: { h: END }, 3: { h: END }, 4: { h: END } });
    report(TOTAL_MS);
    await waitFor(() => expect(key("过渡到下一条")).toBeTruthy(), { timeout: 3000 });
    // 走完以后有两台被挪开过，过渡要把它们带回来
    update({ 1: { h: 700 }, 3: { h: 700 } });
    await press("过渡到下一条");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "按当前位置过渡" })); });
    await waitFor(() => expect(api.moveTargetModel).toHaveBeenCalledOnce());
    plc2Offline();
    update({ 1: { h: END } });
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(2));
    expect(readied(1)).toEqual([1, 2, 4]);
    expect(api.stopModel).not.toHaveBeenCalled();
  });

  it("取消准备只发给带上的、还连着的", async () => {
    open();
    model3Alarm();
    await prepare();
    update({}, { 1: {}, 2: {} });
    await act(async () => { fireEvent.click(within(strip()).getByRole("button", { name: "F1 通道选项" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "取消准备" })); });
    expect(devicesOf(api.actionCancelPrepare)).toEqual([1, 2]);
    await waitFor(() => expect(key("准备")).toBeTruthy());
  });

  it("停在半路后继续：只带上次带上的、现在还能走的", async () => {
    open();
    plc2Offline();
    await prepare();
    await press("GO");
    const middle = { h: 500, status: 16 };
    update({ 1: middle, 2: middle, 4: middle });
    report(10_000);
    await press("停止");
    expect(devicesOf(api.actionStop)).toEqual([1, 2, 4]);
    await waitFor(() => expect(key("继续")?.disabled).toBe(false), { timeout: 3000 });
    plc2Back({ h: 300 });
    update({ 4: { status: 171 } });
    await press("继续");
    // 非强制要先过渡到接入帧，确认后才走
    const confirm = document.querySelector<HTMLButtonElement>('[data-guide="console-action-start-confirm"]');
    if (confirm) await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(api.actionGo).toHaveBeenCalledTimes(2));
    expect(readied(1)).toEqual([1, 2]);
    expect(devicesOf(api.actionGo, 1)).toEqual([1, 2]);
  });
});

it("强制轨迹待 GO 时报过错的，恢复后不带：主控里的准备已经没了", async () => {
  setup({ forced: true });
  open();
  await prepare();
  model3Alarm();
  update({ 3: { status: 16 } });
  expect(absence()).toBe("缺 1 台");
  await press("GO");
  expect(devicesOf(api.actionGo)).toEqual([1, 2, 4]);
});

describe.each([["非强制", false], ["强制", true]])("%s：安全组开着", (_name, forced) => {
  beforeEach(() => setup({ forced, safeGroup: true }));

  it.each([
    ["离线", plc2Offline, "安全组开着，灯架-03 离线，无法准备"],
    ["报警", model3Alarm, "安全组开着，灯架-03 报警（超行程），无法准备"],
    ["两台原因不同", () => { plc2Offline(); update({ 1: { status: 171 } }); }, "安全组开着，灯架-01 等 2 台离线或报错，无法准备"],
  ])("%s：不能准备，写明是哪台；别的动作照常", async (_reason, happen, notice) => {
    open();
    happen();
    await press("准备");
    expect(lastWarning()).toBe(notice);
    expect(api.actionReady).not.toHaveBeenCalled();
    expect(key("准备")).toBeTruthy();
  });

  it("待 GO 时掉一台：准备作废回到待准备，恢复后也要重新准备", async () => {
    open();
    await prepare();
    expect(safeGroupSent()).toBe(1);
    plc2Offline();
    expect(key("GO")).toBeNull();
    expect(key("准备")).toBeTruthy();
    plc2Back();
    expect(key("GO")).toBeNull();
    // 设备端原来的准备先撤掉
    await prepare();
    expect(api.actionCancelPrepare).toHaveBeenCalledOnce();
    expect(api.actionReady).toHaveBeenCalledTimes(2);
    expect(api.actionGo).not.toHaveBeenCalled();
  });

  it.each([["离线", plc2Offline], ["报警", model3Alarm]] as const)(
    "运行中一台%s：停整条由 C++ 处理，控台不发停止也不弹提示，停下后显示已停止", async (_reason, happen) => {
      open();
      await prepare();
      await press("GO");
      const moving = { h: 500, status: 17 };
      update({ 1: moving, 2: moving, 3: moving, 4: moving });
      report(5000);
      happen();
      report(5100);
      expect(absence()).toBe("缺 1 台");
      expect(cards.cards[0]!.status).toBe("running");
      // C++ 把其余几台停下，这条动作不再上报
      const halted = { h: 520, status: 16 };
      update({ 1: halted, 2: halted, 4: halted });
      await waitFor(() => expect(cards.cards[0]?.status).toBe("stopped"), { timeout: 3000 });
      expect(api.actionStop).not.toHaveBeenCalled();
      expect(mocks.toast.error).not.toHaveBeenCalled();
      expect(cards.completedByItem.size).toBe(0);
    });
});

describe("不管安全组都拦下", () => {
  it.each([false, true])("未耦合、禁用、正在运动（安全组 %s）", async (safeGroup) => {
    setup({ safeGroup });
    open();
    for (const [status, reason] of [[2, "未耦合"], [255, "禁用"], [17, "未静止"]] as const) {
      update({ 3: { status } });
      expect(absence()).toBeNull();
      await press("准备");
      expect(lastWarning()).toBe(`灯架-03 ${reason}，无法准备`);
    }
    expect(api.actionReady).not.toHaveBeenCalled();
  });

  it("全部离线或报错", async () => {
    setup({ members: [3, 4] });
    open();
    plc2Offline();
    update({ 4: { status: 171 } });
    await press("准备");
    expect(lastWarning()).toBe("灯架-03 等 2 台离线或报错，无法准备");
    expect(api.actionReady).not.toHaveBeenCalled();
  });

  it("有的主控在仿真、有的是实机：准备和 GO 都拦；用不到那台的动作照常", async () => {
    open();
    const mixed = { ...ALL, 2: { id: 9, simulation: true } };
    update({}, mixed);
    await press("准备");
    expect(lastWarning()).toBe("动作里有的主控在仿真，有的是实机，先切成一致");
    expect(api.actionReady).not.toHaveBeenCalled();
    await prepare("F2");
    update({}, ALL);
    await prepare();
    update({}, mixed);
    await press("GO");
    expect(api.actionGo).not.toHaveBeenCalled();
    expect(lastWarning()).toBe("动作里有的主控在仿真，有的是实机，先切成一致");
  });

  it("待 GO 时全部掉线", async () => {
    setup({ members: [3] });
    open();
    await prepare();
    plc2Offline();
    await press("GO");
    expect(lastWarning()).toBe("灯架-03 离线，不能执行");
    expect(api.actionGo).not.toHaveBeenCalled();
    plc2Back();
    await press("GO");
    expect(api.actionGo).toHaveBeenCalledOnce();
  });
});

describe("单帧", () => {
  it("少一台照样按各自的时刻走，其余到位就算走完", async () => {
    setup({ singleFrame: true });
    open();
    plc2Offline();
    await prepare();
    expect(readied()).toEqual([1, 2, 4]);
    expect(absence()).toBe("缺 1 台");
    await press("GO");
    update({ 1: { h: END }, 2: { h: END }, 4: { h: END } });
    report(cards.cards[0]!.totalMs!);
    await waitFor(() => expect(key("准备下一条")).toBeTruthy(), { timeout: 3000 });
    expect([...cards.completedByItem.values()][0]).toMatchObject({ deviceIds: [1, 2, 4] });
  });

  it("运行中掉线又回来、停在别处：不影响其余走完", async () => {
    setup({ singleFrame: true });
    open();
    await prepare();
    await press("GO");
    report(1000);
    plc2Offline();
    plc2Back({ h: 300 });
    update({ 1: { h: END }, 2: { h: END }, 4: { h: END } });
    report(cards.cards[0]!.totalMs!);
    await waitFor(() => expect(cards.completedByItem.size).toBe(1), { timeout: 3000 });
  });
});
