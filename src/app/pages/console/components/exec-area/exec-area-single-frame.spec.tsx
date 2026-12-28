// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineBlock, ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import type { ControlledObjectConfig, ProjectDocument } from "@/app/project/project-document-types";
import { buildActionCardSeed } from "../../hooks/action-card-seed";
import { ConsoleModeProvider } from "../../hooks/use-console-mode";
import { ExecCardsProvider, useExecCards } from "../../hooks/use-exec-cards";
import { ExecutorSlotsProvider } from "../../hooks/use-executor-slots";
import { sequenceReadyFingerprint } from "../../hooks/sequence-execution";
import type { PageItems } from "../../hooks/program-context";
import { modelFault } from "../monitor-grid/monitor-status";
import { motionProgramToProgram } from "../program-panel/resolve-program-motion";

type Live = Record<number, { h: number; status?: number }>;

const { toasts, project, selectEntry, live, transition } = vi.hoisted(() => ({
  toasts: { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() },
  project: { document: null as unknown as ProjectDocument },
  selectEntry: { current: (_chapter: string, _channel: number, _entry: string) => {} },
  live: { snapshots: [] as unknown[] },
  transition: { run: vi.fn(async () => false), stop: vi.fn(), active: null },
}));

vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "p", document: project.document } }) }));
vi.mock("../../hooks/use-channel-transition", () => ({ useChannelTransition: () => transition }));
vi.mock("../build-debug/build-debug-context", () => ({ useBuildDebug: () => ({ coupledObjectIds: new Set([1, 2, 3]) }) }));
vi.mock("../../hooks/use-edit-sequence", () => ({ useEditSequence: () => null }));
vi.mock("../action-builder/use-action-builder", () => ({ useActionBuilder: () => ({ draftSequenceIds: new Set() }) }));
vi.mock("../../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => ({ sequenceId: null, togglePreview: vi.fn(), startPreview: vi.fn(), stopPreview: vi.fn() }),
}));
vi.mock("../../hooks/use-controlled-objects", () => {
  const value = () => ({
    snapshots: live.snapshots,
    getById: (id: number) => (live.snapshots as { descriptor: { id: number } }[]).find((item) => item.descriptor.id === id),
    motorSnapshots: [],
  });
  return { useControlledObjects: value, useOptionalControlledObjects: value };
});
vi.mock("../../hooks/use-program", () => ({
  useProgram: () => ({
    program: { id: "a", name: "节目", chapters: [{ id: "ch", name: "第一章", items: [] }] },
    currentChapterId: "ch", setCurrentChapter: vi.fn(), moveItemToChannel: vi.fn(),
    selectChannelEntry: (chapter: string, channel: number, entry: string) => selectEntry.current(chapter, channel, entry),
  }),
}));

import { ExecArea } from "./exec-area";

const objectOf = (id: number): ControlledObjectConfig => ({
  id, name: `模型 ${id}`, controlType: 2, enabledVirtualAxes: ["v1"], shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 }, dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 }, centerOffset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
  color: "#869398", pulleyDistance: 0, modelRunDirection: 1, driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
  maxAxisVelocity: 400, motionParams: { h: { ...MOTION_DEFAULTS.move, maxAngle: 8000 } }, params: {},
});
const pose = (id: string, objectId: number, atMs: number, v1: number): TimelineBlock => ({ id, kind: "pose", objectId, atMs, pose: { v1 } });
const single = (id: number, name: string, blocks: TimelineBlock[], change: Partial<ActionSequenceConfig> = {}): ActionSequenceConfig =>
  ({ id, name, trajectoryMode: false, blocks, segments: [], ...change });

/** F1：景片就位（单帧，模型 1 在 0 s、模型 2 在 100 s）→ 回位（单帧）；F2：多帧，也用模型 2 */
const setup = (change: Partial<ActionSequenceConfig> = {}, safeGroup = false) => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [objectOf(1), objectOf(2), objectOf(3)];
  document.motion.actionSequences = [
    single(11, "景片就位", [pose("a", 1, 0, 3000), pose("b", 2, 100_000, 2000)], change),
    single(12, "回位", [pose("c", 1, 0, 0), pose("d", 2, 5000, 500)]),
    { id: 13, name: "升降", trajectoryMode: false, segments: [], blocks: [pose("e", 2, 0, 500), pose("f", 2, 20_000, 900)] },
  ];
  const item = (refId: number, entryId: string, channelIndex: number) =>
    ({ kind: "sequence" as const, refId, entryId, channelIndex, ...(safeGroup ? { runOptions: { safeGroup: true, reverse: true, nearest: true } } : {}) });
  document.motion.programs = [{ id: "a", name: "节目", chapters: [{
    id: "ch", name: "第一章", items: [item(11, "first", 0), item(12, "second", 0), item(13, "third", 1)],
  }] }];
  project.document = document;
};

const reports: { push: (runTime: number, state?: number, actionId?: number) => void } = { push: () => {} };
let sendReport: ((message: unknown) => void) | null = null;
const api = {
  actionReady: vi.fn(async (_items: unknown[]) => ({ success: true, data: [] })),
  actionGo: vi.fn(async (_items: unknown[]) => ({ success: true, data: [] })),
  actionStop: vi.fn(async (_items: unknown[]) => ({ success: true, data: [] })),
  actionCancelPrepare: vi.fn(async (_items: unknown[]) => ({ success: true, data: [] })),
  actionSpeedScale: vi.fn(async (_items: unknown[]) => ({ success: true, data: [] })),
  moveTargetModel: vi.fn(async () => ({ success: true })),
  onReadActionRun: (listener: (message: unknown) => void) => {
    sendReport = listener;
    return () => { sendReport = null; };
  },
};

let setLive: (next: Live) => void = () => {};
let cards: ReturnType<typeof useExecCards>;
const CardsProbe = () => { cards = useExecCards(); return null; };

const Stage = ({ initial }: { initial: Live }) => {
  const [models, setModels] = useState(initial);
  const [selected, setSelected] = useState<Record<number, string>>({});
  setLive = setModels;
  selectEntry.current = (_chapter, channel, entry) => setSelected((current) => ({ ...current, [channel]: entry }));
  const snapshots = useMemo(() => Object.entries(models).map(([id, { h, status = 16 }]) => ({
    descriptor: { id: Number(id), name: `模型 ${id}`, dimensions: [] }, live: true, modelStatus: status, positions: { h },
  })), [models]);
  live.snapshots = snapshots;
  const document = project.document;
  const pageItems = useMemo((): PageItems => ({
    chapterId: "ch", startIndex: 0, sequences: motionProgramToProgram(document.motion)!.chapters[0]!.items, selectedEntries: selected,
  }), [document, selected]);
  const fingerprints = useMemo(() => Object.fromEntries(document.motion.actionSequences.map((item) => [item.id, sequenceReadyFingerprint(item)])), [document]);
  const faults = useMemo(() => new Map(snapshots.flatMap((item) => {
    const fault = modelFault(item as never);
    return fault ? [[item.descriptor.id, fault] as const] : [];
  })), [snapshots]);
  return (
    <ConsoleModeProvider>
      <ExecCardsProvider idleObjectIds={new Set(snapshots.filter((item) => item.modelStatus === 16).map((item) => item.descriptor.id))}
        getById={id => snapshots.find(item => item.descriptor.id === id)}
        faultByObjectId={faults} resolveActionSeed={(actionId) => buildActionCardSeed(actionId, document, [])}>
        <ExecutorSlotsProvider pageItems={pageItems} sequenceFingerprints={fingerprints}>
          <ExecArea />
          <CardsProbe />
        </ExecutorSlotsProvider>
      </ExecCardsProvider>
    </ConsoleModeProvider>
  );
};

const START: Live = { 1: { h: 0 }, 2: { h: 500 }, 3: { h: 0 } };
const strip = (label = "F1") => screen.getByRole("group", { name: label });
const key = (label: string, name: string) => within(strip(label)).getByRole("button", { name: `${label} ${name}` }) as HTMLButtonElement;
const press = async (label: string, name: string) => {
  await waitFor(() => expect(key(label, name).disabled).toBe(false));
  await act(async () => { fireEvent.click(key(label, name)); });
};
const rows = (label = "F1") => within(within(strip(label)).getByRole("list", { name: "出发顺序" })).getAllByRole("listitem").map((item) => item.textContent);
const start = async (live = START) => {
  render(<Stage initial={live} />);
  await press("F1", "准备");
  await press("F1", "GO");
  await waitFor(() => expect(api.actionGo).toHaveBeenCalled());
};
const readyItem = (call = 0) => (api.actionReady.mock.calls[call]![0] as Record<string, never>[])[0]! as unknown as {
  actionId: number; trajectoryMode: boolean; runDirection: boolean; safeGroup: number; speedScale?: number;
  modelList: { deviceId: number; timeBlockList: { time: number; virtualAxis: { pos: number; vel: number }[] }[] }[];
  timelineList: { modelId: number; segmentList: { startTime: number; position: number }[] }[];
};

beforeEach(() => {
  setup();
  reports.push = (runTime, state = 4, actionId = 11) => act(() => sendReport?.({
    success: true, data: [{ actionId, state, runTime, loopCount: 1, loopCountSet: 1 }],
  }));
  vi.stubGlobal("csocketApi", api);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("推子槽运行引用错峰单帧的父动作", () => {
  const parent = (forced = false, atMs = 30_000) => {
    const child = project.document.motion.actionSequences[0]!;
    project.document.motion.actionSequences[0] = single(11, "父动作", [
      buildSequenceRefBlock({ ...child, id: 88 }, { id: "ref", atMs }),
    ], { trajectoryMode: forced });
  };

  it.each([false, true])("按准备实位展开，父动作一次 GO，保留多帧推子和实际结束时刻（强制 %s）", async forced => {
    parent(forced);
    await start();
    expect(within(strip()).getByRole("slider")).toBeTruthy();
    expect(within(strip()).queryByText("单帧")).toBeNull();
    expect(api.actionReady).toHaveBeenCalledTimes(1);
    expect(api.actionGo).toHaveBeenCalledTimes(1);
    expect(readyItem()).toMatchObject({ actionId: 11, trajectoryMode: forced });
    if (forced) {
      const track = readyItem().timelineList.find(entry => entry.modelId === 2)!;
      expect(track.segmentList).toContainEqual(expect.objectContaining({ startTime: 130_000, position: 500 }));
    } else {
      const frames = readyItem().modelList.find(entry => entry.deviceId === 2)!.timeBlockList;
      const move = frames.findIndex(frame => frame.virtualAxis[0]!.vel > 0);
      expect(frames[move - 1]).toMatchObject({ time: 130_000, virtualAxis: [{ pos: 500 }] });
      expect(frames[move]).toMatchObject({ time: 162_000, virtualAxis: [{ pos: 2000 }] });
    }
    const task = cards.cards.find(card => card.status === "running")!;
    expect(task.singleFrame).toBeFalsy();
    expect(task.totalMs).toBe(162_000);
    expect(task.referenceMotion?.sequence.id).toBe(11);
    act(() => cards.setSpeed(task.id, 50));
    await waitFor(() => expect(api.actionSpeedScale).toHaveBeenCalled());
  });

  it("等待段停止再继续，第一次运动和等待段仍按原时间轴下发", async () => {
    parent();
    await start();
    const first = readyItem().modelList;
    act(() => setLive({ ...START, 1: { h: 3000 } }));
    reports.push(110_000);
    await press("F1", "停止");
    await waitFor(() => expect(key("F1", "继续").disabled).toBe(false), { timeout: 3500 });
    await press("F1", "继续");
    const confirm = document.querySelector<HTMLButtonElement>('[data-guide="console-action-start-confirm"]');
    if (confirm) await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(api.actionGo).toHaveBeenCalledTimes(2));
    expect(readyItem(1).modelList).toEqual(first);
    expect(cards.cards[0]!.totalMs).toBe(162_000);
    expect(cards.cards[0]!.stopRequestedAt).toBeUndefined();
  });

  it("后续同一模型已有定时动作时拒绝重叠，不能提前下发", async () => {
    parent();
    project.document.motion.actionSequences[0]!.blocks.push(pose("next", 2, 145_000, 900));
    render(<Stage initial={START} />);
    await press("F1", "准备");
    expect(api.actionReady).not.toHaveBeenCalled();
    expect(toasts.warning).toHaveBeenCalledWith(expect.stringMatching(/重叠|冲突/));
  });
});

describe("推子槽运行单帧", () => {
  it("准备前列出出发时刻，标明单帧，没有推子", () => {
    render(<Stage initial={START} />);
    expect(rows()).toEqual(["模型 10:00", "模型 21:40"]);
    expect(within(strip()).getByText("单帧")).toBeTruthy();
    expect(within(strip()).queryByRole("slider")).toBeNull();
    expect(strip().textContent).toContain("末次出发 1:40");
    // 多帧的槽不变
    expect(within(strip("F2")).getByRole("slider")).toBeTruthy();
    expect(within(strip("F2")).queryByText("单帧")).toBeNull();
  });

  it("准备不弹接入点选择，按实机位置下发；GO 后显示下一台还有多久", async () => {
    await start();
    expect(screen.queryByRole("dialog")).toBeNull();
    const item = readyItem();
    expect(item).toMatchObject({ actionId: 11, trajectoryMode: false, runDirection: true });
    expect(item.modelList.map((model) => model.timeBlockList.map((frame) => [frame.time, frame.virtualAxis[0]!.pos, frame.virtualAxis[0]!.vel])))
      .toEqual([[[0, 0, 0], [62_000, 3000, 50]], [[0, 500, 0], [100_000, 500, 0], [132_000, 2000, 50]]]);
    expect(api.actionGo).toHaveBeenCalledWith([expect.objectContaining({ actionId: 11, runDirection: 1, speedScale: 1, loopCount: 1 })]);

    act(() => setLive({ ...START, 1: { h: 1000, status: 17 } }));
    reports.push(20_000);
    await waitFor(() => expect(rows()).toEqual(["模型 1运行中", "模型 21:20 后"]));
    act(() => setLive({ ...START, 1: { h: 3000 } }));
    reports.push(72_000);
    await waitFor(() => expect(rows()).toEqual(["模型 1已到位", "模型 20:28 后"]));
    expect(strip().textContent).toContain("1:12 / 2:12");
    // 运行中从哪里调速都不下发
    act(() => cards.setSpeed(cards.cards.find((card) => card.status === "running")!.id, 50));
    expect(api.actionSpeedScale).not.toHaveBeenCalled();
    expect(cards.cards.find((card) => card.status === "running")!.speedPercent).toBe(100);
  });

  it.each([false, true])("转台错峰跨零只发一次 GO，保持、出发和到位沿用同一条短弧（强制 %s）", async trajectoryMode => {
    setup({ blocks: [pose("a", 1, 0, 3000), pose("b", 2, 100_000, 10)], trajectoryMode });
    const objects = project.document.setup.controlledObjects;
    objects[1] = { ...objects[1]!, controlType: 4, motionParams: { h: { ...MOTION_DEFAULTS.rotation } } };
    await start({ ...START, 2: { h: 350 } });
    expect(api.actionReady).toHaveBeenCalledTimes(1);
    const item = readyItem();
    expect(item.trajectoryMode).toBe(trajectoryMode);
    const rows = item.timelineList.find(row => row.modelId === 2)!.segmentList;
    expect(rows[0]).toMatchObject({ startTime: 0, position: 350 });
    expect(rows[1]).toMatchObject({ startTime: 100_000, position: 350 });
    expect(rows.at(-1)).toMatchObject({ startTime: 102_400, position: 370 });
    const moves = item.modelList.find(row => row.deviceId === 2)!.timeBlockList;
    expect(moves.at(-1)!.virtualAxis[0]!.pos).toBe(10);
    act(() => setLive({ ...START, 1: { h: 3000 }, 2: { h: trajectoryMode ? 370 : 10 } }));
    reports.push(102_400);
    await waitFor(() => expect(cards.completedByItem.size).toBe(1), { timeout: 3000 });
    expect(api.actionGo).toHaveBeenCalledTimes(1);
  });

  it("强制单帧 GO 复核接受跨零的 0.04° 读数波动", async () => {
    setup({ blocks: [pose("a", 1, 0, 10)], trajectoryMode: true });
    const objects = project.document.setup.controlledObjects;
    objects[0] = { ...objects[0]!, controlType: 4, motionParams: { h: { ...MOTION_DEFAULTS.rotation } } };
    render(<Stage initial={{ ...START, 1: { h: 359.98 } }} />);
    await press("F1", "准备");
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(1));
    act(() => setLive({ ...START, 1: { h: 0.02 } }));
    await press("F1", "GO");
    expect(api.actionGo).toHaveBeenCalledTimes(1);
  });

  it("转台准备后漂移 0.8°，GO 拒绝并要求重新准备", async () => {
    setup({ blocks: [pose("a", 1, 0, 90)] });
    const objects = project.document.setup.controlledObjects;
    objects[0] = { ...objects[0]!, controlType: 4, motionParams: { h: { ...MOTION_DEFAULTS.rotation } } };
    render(<Stage initial={{ ...START, 1: { h: 10 } }} />);
    await press("F1", "准备");
    act(() => setLive({ ...START, 1: { h: 10.8 } }));
    await press("F1", "GO");
    expect(api.actionGo).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").textContent).toContain("重新准备");
  });

  it("预计时间已过但实际停在半路，不能显示已到位或把末帧登记为完成", async () => {
    await start();
    act(() => setLive({ ...START, 1: { h: 1200 } }));
    reports.push(72_000);
    expect(rows()).toEqual(["模型 1未到位", "模型 20:28 后"]);
    act(() => setLive({ ...START, 1: { h: 3000 }, 2: { h: 1000 } }));
    reports.push(132_000);
    await waitFor(() => expect(cards.cards[0]?.status).toBe("stopped"), { timeout: 3000 });
    expect(cards.completedByItem.size).toBe(0);
    expect(rows()).toEqual(["模型 1已到位", "模型 2未到位"]);
    expect(within(strip()).queryByRole("button", { name: "F1 准备下一条" })).toBeNull();
    expect(key("F1", "准备").disabled).toBe(false);
    // 后来的位置变化不应覆盖当次停点记录。重新准备才采用新的实位。
    act(() => setLive({ ...START, 1: { h: 2800 }, 2: { h: 2000 } }));
    expect(rows()).toEqual(["模型 1已到位", "模型 2未到位"]);
    await press("F1", "准备");
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(2));
    expect(readyItem(1).modelList[0]!.timeBlockList[0]!.virtualAxis[0]!.pos).toBe(2800);
  });

  it("强制轨迹：同一套操作，曲线从实机位置开始，安全组随报文下发", async () => {
    setup({ trajectoryMode: true }, true);
    await start({ ...START, 2: { h: 512 } });
    const item = readyItem();
    // 条目上存着的就近、反向不起作用
    expect(item).toMatchObject({ trajectoryMode: true, runDirection: true, safeGroup: 1, speedScale: 1 });
    expect(item.timelineList[1]!.segmentList[0]).toMatchObject({ startTime: 0, position: 512 });
    expect(item.timelineList[1]!.segmentList[1]!.startTime).toBe(100_000);
    expect(api.actionGo).toHaveBeenCalledWith([expect.objectContaining({ trajectoryMode: true, runDirection: 1 })]);
  });

  it("停止后只能重新准备，从新的实机位置、从头计时", async () => {
    await start();
    act(() => setLive({ ...START, 1: { h: 1950, status: 17 } }));
    reports.push(40_000);
    await press("F1", "停止");
    expect(api.actionStop).toHaveBeenCalledWith([expect.objectContaining({ actionId: 11, deviceId: [1, 2] })]);
    act(() => setLive({ ...START, 1: { h: 1950 } }));
    await waitFor(() => expect(key("F1", "结束")).toBeTruthy(), { timeout: 3000 });
    expect(within(strip()).queryByRole("button", { name: "F1 继续" })).toBeNull();
    expect(rows()).toEqual(["模型 10:00", "模型 21:40"]);

    await press("F1", "准备");
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(2));
    expect(readyItem(1).modelList.map((model) => model.timeBlockList.at(-1)!.time)).toEqual([23_000, 132_000]);
    await waitFor(() => expect(key("F1", "GO").disabled).toBe(false));
  });

  it("走完判为已结束，C 键准备下一条单帧：不发目标位置运动，等 GO", async () => {
    await start();
    act(() => setLive({ ...START, 1: { h: 3000 }, 2: { h: 2000 } }));
    reports.push(132_000);
    await waitFor(() => expect(key("F1", "准备下一条")).toBeTruthy(), { timeout: 3000 });
    await press("F1", "准备下一条");
    await waitFor(() => expect(api.actionReady).toHaveBeenCalledTimes(2));
    expect(readyItem(1)).toMatchObject({ actionId: 12 });
    await waitFor(() => expect(key("F1", "GO").disabled).toBe(false));
    expect(strip().textContent).toContain("回位");
    expect(transition.run).not.toHaveBeenCalled();
    expect(api.moveTargetModel).not.toHaveBeenCalled();
    expect(api.actionGo).toHaveBeenCalledTimes(1);
  });

  it("模型都已在位时不下发，直接按走完处理", async () => {
    render(<Stage initial={{ ...START, 1: { h: 3000 }, 2: { h: 2000 } }} />);
    await press("F1", "准备");
    await waitFor(() => expect(key("F1", "准备下一条")).toBeTruthy());
    expect(toasts.info).toHaveBeenCalledWith("「景片就位」的模型都已在目标位置");
    expect(api.actionReady).not.toHaveBeenCalled();
  });

  it("算不出来时说明是哪台，不下发", async () => {
    render(<Stage initial={{ ...START, 2: { h: -40 } }} />);
    await press("F1", "准备");
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith("「模型 2」当前位置 -40 mm 超出行程"));
    expect(api.actionReady).not.toHaveBeenCalled();
  });
});

describe("等待出发的模型算占用", () => {
  const holdNextGo = () => {
    let reply!: (success: boolean) => void;
    api.actionGo.mockImplementationOnce(() => new Promise((resolve) => {
      reply = (success) => resolve({ success, data: [] });
    }));
    return async (success: boolean) => { await act(async () => { reply(success); }); };
  };

  it("先上报运行又按停止，迟到的 GO 回执保留停止中和任务归属", async () => {
    const reply = holdNextGo();
    await start();
    reports.push(500);
    const id = cards.cards[0]!.id;
    act(() => cards.stop(id));
    const requested = cards.cards[0]!.stopRequestedAt;
    expect(requested).toBeDefined();
    await reply(true);
    expect(cards.cards).toHaveLength(1);
    expect(cards.cards[0]).toMatchObject({
      id, status: "stopping", stopRequestedAt: requested, source: { kind: "fader" }, run: { runTimeMs: 500 },
    });
    expect(api.actionStop).toHaveBeenCalledOnce();
  });

  it.each([false, true])("先停稳再收到 GO 回执，保持已停止或已关闭（关闭 %s）", async (close) => {
    const reply = holdNextGo();
    await start();
    reports.push(500);
    const id = cards.cards[0]!.id;
    act(() => cards.stop(id));
    await waitFor(() => expect(cards.cards[0]?.status).toBe("stopped"), { timeout: 3000 });
    if (close) act(() => cards.close(id));
    await reply(true);
    if (close) expect(cards.cards).toHaveLength(0);
    else expect(cards.cards[0]).toMatchObject({ id, status: "stopped", plcActive: false });
    expect(cards.completedByItem.size).toBe(0);
  });

  it.each([["F1", "F2"], ["F2", "F1"]])("%s 的本地 GO 等待回执时，%s 不能抢先启动共享模型", async (first, second) => {
    render(<Stage initial={START} />);
    await press("F1", "准备");
    await press("F2", "准备");
    const reply = holdNextGo();
    await press(first, "GO");
    await press(second, "GO");
    expect(api.actionGo).toHaveBeenCalledTimes(1);
    expect(toasts.warning).toHaveBeenLastCalledWith("动作涉及的设备正在启动");

    // 明确拒绝后释放启动占用，另一槽可再次按 GO。
    await reply(false);
    await press(second, "GO");
    expect(api.actionGo).toHaveBeenCalledTimes(2);
  });

  it("本地 GO 等待回执时，不共享模型的两槽仍可并发启动", async () => {
    setup({ blocks: [pose("a", 1, 0, 3000)] });
    render(<Stage initial={START} />);
    await press("F1", "准备");
    await press("F2", "准备");
    const reply = holdNextGo();
    await press("F1", "GO");
    await press("F2", "GO");
    expect(api.actionGo).toHaveBeenCalledTimes(2);
    await reply(true);
    expect(cards.cards.filter((card) => card.status === "running")).toHaveLength(2);
  });

  it("别的动作不能准备它，提示还有多久出发；走完后放开", async () => {
    await start();
    act(() => setLive({ ...START, 1: { h: 3000 } }));
    reports.push(72_000);
    await press("F2", "准备");
    expect(toasts.warning).toHaveBeenLastCalledWith("模型 2 在「景片就位」里，0:28 后出发");
    expect(api.actionReady).toHaveBeenCalledTimes(1);
  });

  it("先准备好的另一条也不能 GO：模型 2 位置没变，但已经排在景片就位里", async () => {
    render(<Stage initial={START} />);
    await press("F2", "准备");
    await waitFor(() => expect(key("F2", "GO").disabled).toBe(false));
    await press("F1", "准备");
    await press("F1", "GO");
    reports.push(1000);
    await press("F2", "GO");
    expect(toasts.warning).toHaveBeenLastCalledWith("模型 2 在「景片就位」里，1:39 后出发");
    expect(api.actionGo).toHaveBeenCalledTimes(1);
  });
});

describe("成员报警时看安全组开关", () => {
  it.each([[true, 1], [false, 0]])("安全组 %s：下发停止 %s 次", async (safeGroup, times) => {
    setup({}, safeGroup);
    await start();
    reports.push(20_000);
    act(() => setLive({ ...START, 1: { h: 1000, status: 161 } }));
    reports.push(20_100);
    act(() => setLive({ ...START, 1: { h: 1001, status: 161 } }));
    reports.push(20_200);
    expect(api.actionStop).toHaveBeenCalledTimes(times);
    if (safeGroup) expect(toasts.error).toHaveBeenCalledWith("模型 1 报警（实轴errorstop），正在停止「景片就位」");
  });

  it("强制轨迹由 PLC 处理，控台不重复发停止", async () => {
    setup({ trajectoryMode: true }, true);
    await start();
    reports.push(20_000);
    act(() => setLive({ ...START, 1: { h: 1000, status: 161 } }));
    reports.push(20_100);
    expect(api.actionStop).not.toHaveBeenCalled();
  });
});
