// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { createDefaultSavedView } from "@/app/project/saved-view";
import {
  PROJECT_SCHEMA_VERSION,
  type ControlledObjectConfig,
  type ProjectDocument,
} from "@/app/project/project-document-types";
import {
  getMotionItemRepairIssue,
  getProgramRepairIssues,
  resolveMotionLaunchBlock,
} from "@/app/project/project-motion-readiness";
import { ConsoleModeProvider } from "../../hooks/use-console-mode";
import type { ExecCard } from "../../hooks/use-exec-cards";
import type { PageItems } from "../../hooks/program-context";
import {
  ExecutorSlotsProvider,
  programItemKey,
  type FaderSlotState,
} from "../../hooks/use-executor-slots";
import type { ChapterItem, Program } from "../program-panel/program-data";
import { FaderSlot } from "./executors/fader-slot";

const {
  toastWarning,
  toastError,
  launchMock,
  stopSequenceMock,
  releaseSequenceMock,
  cancelPreparedSequenceMock,
  localSequenceTransport,
  faderSlotsRef,
  documentRef,
  capturedTriggers,
  programState,
  actionBuilderState,
  readySequenceMock,
  goSequenceMock,
  startLocalAuthoredSequenceMock,
  resolveSequenceSpeedCapMock,
  markSlotReadyMock,
  clearSlotReadyMock,
  setSlotBusyMock,
  setSlotRunningMock,
  syncRunningSlotsMock,
  setSlotRunOptionsMock,
  realSlotsRef,
  execCardsRef,
  nextSlotRef,
  selectChannelEntryMock,
  stopCardMock,
  closeMock,
  coupledObjectIdsRef,
  snapshotsRef,
} = vi.hoisted(() => ({
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  launchMock: vi.fn(() => "card-1"),
  stopSequenceMock: vi.fn(async () => undefined),
  releaseSequenceMock: vi.fn(async (): Promise<
    { ok: true } | { ok: false; toast: "warning" | "error"; message: string }
  > => ({ ok: true })),
  cancelPreparedSequenceMock: vi.fn(async (): Promise<
    { ok: true } | { ok: false; toast: "warning" | "error"; message: string }
  > => ({ ok: true })),
  localSequenceTransport: {
    saveAction: vi.fn(),
    syncCall: vi.fn(),
    stopAction: vi.fn(),
  },
  readySequenceMock: vi.fn(async (args: { sequenceId: number; faderPercent?: number }) => ({
    ok: true as const,
    name: args.sequenceId === 15 ? "正常序列" : String(args.sequenceId),
    sequenceHandle: { actionId: args.sequenceId },
    fingerprint: `fp-${args.sequenceId}`,
    speedPercent: args.faderPercent ?? 100,
  })),
  goSequenceMock: vi.fn(async (args: { sequenceId: number; faderPercent?: number }) => ({
    ok: true as const,
    name: args.sequenceId === 15 ? "正常序列" : String(args.sequenceId),
    speedPercent: args.faderPercent ?? 100,
    sequenceHandle: { actionId: args.sequenceId },
  })),
  startLocalAuthoredSequenceMock: vi.fn(async (args: { sequenceId: number }) => ({
    ok: true as const,
    name: args.sequenceId === 15 ? "正常序列" : args.sequenceId,
    speedPercent: 100,
    sequenceHandle: { actionNo: 1 },
  })),
  resolveSequenceSpeedCapMock: vi.fn(
    (): { ok: true; maxPercent: number | null } | { ok: false; maxPercent: number; message: string } => ({
      ok: true,
      maxPercent: null,
    }),
  ),
  markSlotReadyMock: vi.fn(),
  clearSlotReadyMock: vi.fn(),
  setSlotBusyMock: vi.fn(),
  setSlotRunningMock: vi.fn(),
  syncRunningSlotsMock: vi.fn(),
  setSlotRunOptionsMock: vi.fn(),
  /** true 时用真的 ExecutorSlotsProvider，验证推子槽显示 */
  realSlotsRef: { current: false },
  execCardsRef: {
    current: [] as ExecCard[],
  },
  closeMock: vi.fn(),
  selectChannelEntryMock: vi.fn(),
  stopCardMock: vi.fn(),
  nextSlotRef: { current: null as FaderSlotState | null },
  coupledObjectIdsRef: {
    current: new Set<number>([1]),
  },
  faderSlotsRef: {
    current: [] as FaderSlotState[],
  },
  documentRef: {
    current: null as ProjectDocument | null,
  },
  snapshotsRef: {
    current: [{ descriptor: { id: 1 }, positions: { h: 10, p: 0, y: 0 } }] as Array<{
      descriptor: { id: number };
      positions: { h?: number; p?: number; y?: number } | null;
    }>,
  },
  capturedTriggers: {
    onTriggerSequence: null as null | ((slotIndex: number, sequenceId: number) => void),
  },
  programState: {
    current: {
      id: "program-a",
      name: "节目 A",
      chapters: [] as Program["chapters"],
    } satisfies Program,
  },
  actionBuilderState: {
    current: {
      draftSequenceIds: new Set<number>(),
      sequences: [
        {
          id: 14,
          name: "空序列",
          trajectoryMode: false,
          blocks: [],
          segments: [],
        },
        {
          id: 15,
          name: "正常序列",
          trajectoryMode: false,
          blocks: [
            {
              id: "tr-1",
              kind: "pose",
              objectId: 1,
              atMs: 1000,
              pose: { v1: 0, v2: 0, v3: 0 },
            },
          ],
          segments: [],
        },
      ],
      programs: [] as Array<{
        id: string;
        name: string;
        type: "program";
        children: Array<{
          id: string;
          name: string;
          type: "chapter";
          children: Array<{ id: string; name: string; type: "sequence" }>;
        }>;
      }>,
      dockMode: "sequence" as const,
      selectedSequenceId: null as number | null,
      selectedObjectIds: [] as string[],
      getTimelineObject: () => null,
      handleSequenceSelect: vi.fn(),
      handleCreateSequence: vi.fn(),
      handleProgramItemInsert: vi.fn(),
      handleChapterAdd: vi.fn(),
      handleProgramItemRemove: vi.fn(),
      handleProgramItemMove: vi.fn(),
    },
  },
}));

vi.mock("sonner", () => ({
  toast: {
    warning: (...args: unknown[]) => toastWarning(...args),
    success: vi.fn(),
    error: (...args: unknown[]) => toastError(...args),
    message: vi.fn(),
  },
}));

vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: documentRef.current
      ? { id: "proj-1", document: documentRef.current }
      : null,
  }),
}));

vi.mock("../../hooks/use-exec-cards", async () => {
  const actual = await vi.importActual<typeof import("../../hooks/use-exec-cards")>(
    "../../hooks/use-exec-cards",
  );
  return {
    ...actual,
    useExecCards: () => ({
      cards: execCardsRef.current,
      launch: launchMock,
      pause: vi.fn(),
      resume: vi.fn(),
      stop: stopCardMock,
      skipNext: vi.fn(),
      setSpeed: vi.fn(),
      emergencyStopAll: vi.fn(),
      close: (...args: unknown[]) => closeMock(...args),
    }),
  };
});

vi.mock("../../hooks/use-executor-slots", async () => {
  const actual = await vi.importActual<typeof import("../../hooks/use-executor-slots")>(
    "../../hooks/use-executor-slots",
  );
  return {
    ...actual,
    useExecutorSlots: () =>
      realSlotsRef.current
        ? actual.useExecutorSlots()
        : {
      faderSlots: faderSlotsRef.current,
      nextFaderSlot: (slot: FaderSlotState) => slot.itemKey === F1_KEY ? nextSlotRef.current : null,
      slotForProgramItem: (key: string) => nextSlotRef.current?.itemKey === key ? nextSlotRef.current : faderSlotsRef.current.find((slot) => slot.itemKey === key),
      occupiedSlotForSequence: (id: number, key: string) => faderSlotsRef.current.some((slot) => slot.itemKey !== key && slot.sequence?.id === id && (slot.isBusy || slot.phase === "ready")),
      setFaderValue: vi.fn(),
      setSlotRunning: (...args: unknown[]) => setSlotRunningMock(...args),
      syncRunningSlots: (...args: unknown[]) => syncRunningSlotsMock(...args),
      setSlotBusy: (...args: unknown[]) => setSlotBusyMock(...args),
      setSlotRunOptions: (...args: unknown[]) => setSlotRunOptionsMock(...args),
      markSlotReady: (...args: unknown[]) => markSlotReadyMock(...args),
      clearSlotReady: (...args: unknown[]) => clearSlotReadyMock(...args),
          },
  };
});

vi.mock("../build-debug/build-debug-context", () => ({
  useBuildDebug: () => ({
    coupledObjectIds: coupledObjectIdsRef.current,
  }),
}));

vi.mock("../../hooks/use-program", () => ({
  useProgram: () => ({
    program: programState.current,
    selectChannelEntry: selectChannelEntryMock,
    moveItemToChannel: vi.fn(),
    reorderItemInChapter: vi.fn(),
    moveItemAcrossChapter: vi.fn(),
    currentChapterId: programState.current.chapters[0]?.id ?? "ch-1",
    currentPageIndex: 0,
    setCurrentChapter: vi.fn(),
    nextPage: vi.fn(),
    prevPage: vi.fn(),
    addChapter: vi.fn(),
    addSequence: vi.fn(),
    isProgramEmpty: programState.current.chapters.length === 0,
  }),
}));

vi.mock("../../hooks/use-selection", () => ({
  useSelection: () => ({ clearSelection: vi.fn() }),
}));

vi.mock("../program-panel/go-to-sequences-button", () => ({
  GoToSequencesButton: () => <button type="button">编排动作</button>,
}));

vi.mock("./executors/executors", async () => {
  const actual = await vi.importActual<typeof import("./executors/executors")>(
    "./executors/executors",
  );
  return {
    Executors: (props: React.ComponentProps<typeof actual.Executors>) => {
      capturedTriggers.onTriggerSequence = props.onTriggerSequence;
      return (
        <>
          <actual.Executors {...props} />
          <button type="button" onClick={() => props.onNextSequence("card-stopped")}>force-next</button>
          <button type="button" onClick={() => props.onContinue("card-stopped")}>force-continue</button>
          <button type="button" onClick={() => props.onReverseBack("card-stopped")}>force-back</button>
          <button
            type="button"
            onClick={() => props.onTriggerSequence(0, 14)}
          >
            force-seq-empty
          </button>
          <button
            type="button"
            onClick={() => props.onTriggerSequence(1, 15)}
          >
            force-seq-ok
          </button>
        </>
      );
    },
  };
});

vi.mock("../../hooks/sequence-execution", () => ({
  readySequence: (...args: unknown[]) => readySequenceMock(...args as [{ sequenceId: number }]),
  goSequence: (...args: unknown[]) =>
    goSequenceMock(...args as [{ sequenceId: number; faderPercent?: number }]),
  startLocalAuthoredSequence: (...args: unknown[]) =>
    startLocalAuthoredSequenceMock(...args as [{ sequenceId: number }]),
  stopSequence: (...args: unknown[]) => stopSequenceMock(...args),
  releaseSequence: (...args: unknown[]) => releaseSequenceMock(...(args as [])),
  cancelPreparedSequence: (...args: unknown[]) => cancelPreparedSequenceMock(...(args as [])),
  resolveSequenceSpeedCap: (...args: unknown[]) => resolveSequenceSpeedCapMock(...(args as [])),
  getLocalSequenceTransport: () => localSequenceTransport,
  getSequenceTransport: () => localSequenceTransport,
}));

vi.mock("../action-builder/use-action-builder", () => ({
  useActionBuilder: () => actionBuilderState.current,
}));

const {
  togglePreviewMock,
  startPreviewMock,
  stopPreviewMock,
  previewSequenceIdRef,
} = vi.hoisted(() => ({
  togglePreviewMock: vi.fn(),
  startPreviewMock: vi.fn(),
  stopPreviewMock: vi.fn(),
  previewSequenceIdRef: { current: null as number | null },
}));

vi.mock("../../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => ({
    sequenceId: previewSequenceIdRef.current,
    togglePreview: togglePreviewMock,
    startPreview: startPreviewMock,
    stopPreview: stopPreviewMock,
    cursorMs: 0,
    isPlaying: false,
    holdMode: false,
    faderPercent: 100,
    multiplier: 1,
    totalMs: 0,
    resolved: null,
    setCursorMs: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    setMultiplier: vi.fn(),
  }),
}));

vi.mock("../../hooks/use-controlled-objects", () => ({
  useOptionalControlledObjects: () => null,
  useControlledObjects: () => ({
    snapshots: snapshotsRef.current,
    getById: () => undefined,
    motorSnapshots: [],
  }),
}));

import { ExecArea } from "./exec-area";
import { ContentLibraryPanel } from "../action-builder/content-library/content-library-panel";
import { ProgramPanel } from "../program-panel/program-panel";
import { ExecEmptyState } from "./exec-cards/exec-empty-state";
import { advanceRunningCards } from "../../hooks/advance-running-cards";

/** 测试里的推子槽都挂在章节 ch-1 第 index 项上 */
const slotKey = (index: number, sequenceId: number | null) => programItemKey("ch-1", index, sequenceId);
/** F1 挂空序列 14、F2 挂正常序列 15（ExecArea 各组用例的默认推子槽） */
const F1_KEY = slotKey(0, 14);
const F2_KEY = slotKey(1, 15);

const makeFaderSlot = (overrides: Partial<FaderSlotState> & { index: number }): FaderSlotState => ({
  label: `F${overrides.index + 1}`,
  chapterId: "ch-1",
  itemIndex: overrides.index,
  entryId: `entry-${overrides.index}`,
  channelNote: "", nextSequence: null, queuePosition: 0, queueLength: 1,
  itemKey: slotKey(overrides.index, overrides.sequence?.id ?? null),
  sequence: null,
  faderValue: 100,
  phase: "idle",
  isBusy: false,
  runOptions: { nearest: false, reverse: false, safeGroup: false },
  startPlan: null,
  preparedPoses: null,
  maxSpeedPercent: null,
  readySpeedPercent: null,
  speedPercent: overrides.faderValue ?? 100,
  ...overrides,
});

const withMode = (children: ReactNode) =>
  createElement(ConsoleModeProvider, null, children);

const FIXTURE_OBJECT_ID = 1;

const fixtureObject = (): ControlledObjectConfig => ({
  id: FIXTURE_OBJECT_ID,
  name: "O1",
  controlType: 2,
  enabledVirtualAxes: ["v1"],
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  pulleyDistance: 0,
  modelRunDirection: 1,
  driveAxes: [{ key: "0" }],
  maxAxisVelocity: 200,
  motionParams: { h: { ...MOTION_DEFAULTS.move } },
  params: {},
});

const makeDocument = (): ProjectDocument => ({
  schemaVersion: PROJECT_SCHEMA_VERSION,
  meta: {
    id: "t",
    name: "t",
    createdAt: "2024-01-01T00:00:00Z",
    modifiedAt: "2024-01-01T00:00:00Z",
    author: "test",
    wizard: {
      currentStep: "objects",
      completedSteps: [],
      skippedSteps: [],
      simulationOnly: false,
      wizardCompleted: false,
    },
  },
  setup: {
    plcs: [],
    motors: [],
    controlledObjects: [fixtureObject()],
    alignment: {},
  },
  motion: {
    actionSequences: [
      {
        id: 14,
        name: "空序列",
        trajectoryMode: false,
        blocks: [],
        segments: [],
      },
      {
        id: 15,
        name: "正常序列",
        trajectoryMode: false,
        blocks: [
          {
            id: "ok-pose",
            kind: "pose",
            objectId: FIXTURE_OBJECT_ID,
            atMs: 2000,
            pose: { v1: 10, v2: 0, v3: 0 },
          },
        ],
        segments: [],
      },
      {
        id: 16,
        name: "指令序列",
        trajectoryMode: false,
        blocks: [
          {
            id: "enable-1",
            kind: "instruction",
            presetId: "set-enabled",
            objectId: FIXTURE_OBJECT_ID,
            atMs: 1000,
            instr: { enabled: true },
          },
        ],
        segments: [],
      },
    ],
    programs: [
      {
        id: "program-a",
        name: "节目 A",
        chapters: [
          {
            id: "ch-1",
            name: "章节 1",
            items: [
              { kind: "sequence", refId: 14 },
              { kind: "sequence", refId: 15 },
            ],
          },
        ],
      },
    ],
  },
  rules: { rules: [] },
  view: createDefaultSavedView(),
  snapshots: [],
});

const emptySequenceItem: ChapterItem = {
  kind: "sequence",
  sequence: { id: 14, name: "空序列", durationMs: 0 },
};
const okSequenceItem: ChapterItem = {
  kind: "sequence",
  sequence: { id: 15, name: "正常序列", durationMs: 2000 },
};

afterEach(() => {
  cleanup();
  launchMock.mockClear();
  stopSequenceMock.mockClear();
  releaseSequenceMock.mockClear();
  cancelPreparedSequenceMock.mockClear();
  toastWarning.mockClear();
  toastError.mockClear();
  readySequenceMock.mockClear();
  goSequenceMock.mockClear();
  startLocalAuthoredSequenceMock.mockClear();
  markSlotReadyMock.mockClear();
  resolveSequenceSpeedCapMock.mockClear();
  clearSlotReadyMock.mockClear();
  setSlotBusyMock.mockClear();
  setSlotRunningMock.mockClear();
  syncRunningSlotsMock.mockClear();
  setSlotRunOptionsMock.mockClear();
  togglePreviewMock.mockClear();
  startPreviewMock.mockClear();
  stopPreviewMock.mockClear();
  previewSequenceIdRef.current = null;
  execCardsRef.current = [];
  realSlotsRef.current = false;
  closeMock.mockClear();
  selectChannelEntryMock.mockClear();
  stopCardMock.mockClear();
  nextSlotRef.current = null;
  coupledObjectIdsRef.current = new Set([1]);
  capturedTriggers.onTriggerSequence = null;
  documentRef.current = null;
  snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 10, p: 0, y: 0 } }];
  programState.current = {
    id: "program-a",
    name: "节目 A",
    chapters: [],
  };
  actionBuilderState.current.programs = [];
});

describe("project-motion-readiness (pure)", () => {
  it("derives empty items without persisting repair flags", () => {
    const document = makeDocument();
    const emptySequence = getMotionItemRepairIssue(
      document,
      "sequence",
      14,
    );
    expect(emptySequence?.code).toBe("empty-sequence");
    expect(emptySequence?.message).toBe("动作序列为空，待编排");
    expect(document.motion.actionSequences[0]).not.toHaveProperty("needsRepair");
    expect(getMotionItemRepairIssue(document, "sequence", 15)).toBeNull();
    expect(getMotionItemRepairIssue(document, "sequence", 16)).toBeNull();

    const missingSequence = getMotionItemRepairIssue(document, "sequence", 999);
    expect(missingSequence).not.toBeNull();
  });

  it("reports programs that reference empty or missing motion items (fail closed)", () => {
    const document = makeDocument();
    expect(
      getProgramRepairIssues(document, "program-a").map((issue) => issue.itemId),
    ).toEqual([14]);
    expect(
      getProgramRepairIssues(document, "program-a").every(
        (issue) => issue.code === "program-ref-empty",
      ),
    ).toBe(true);

    document.motion.programs[0]!.chapters[0]!.items.push({
      kind: "sequence",
      refId: 99,
    });
    const withMissing = getProgramRepairIssues(document, "program-a");
    expect(withMissing.map((issue) => issue.itemId)).toContain(99);
    expect(withMissing.find((issue) => issue.itemId === 99)?.code).toBe(
      "program-ref-empty",
    );
  });

  it("resolveMotionLaunchBlock fails closed for missing document/items", () => {
    const document = makeDocument();
    expect(resolveMotionLaunchBlock(null, "sequence", 15)).not.toBeNull();
    expect(resolveMotionLaunchBlock(document, "sequence", "nope")).not.toBeNull();
    expect(resolveMotionLaunchBlock(document, "sequence", 14)?.code).toBe(
      "empty-sequence",
    );
    expect(resolveMotionLaunchBlock(document, "sequence", 15)).toBeNull();
    expect(resolveMotionLaunchBlock(document, "sequence", 16)).toBeNull();
  });
});

describe("FaderSlot Ready/GO gate", () => {
  it("distinguishes repeated queue entries by position and their own notes", () => {
    const sequence = { id: 15, name: "重复动作", durationMs: 2000 };
    const slot = makeFaderSlot({
      index: 0, sequence, nextSequence: sequence, queuePosition: 1, queueLength: 3,
      channelNote: "舞监左手位", itemNote: "第一次返场", nextItemNote: "第二次返场",
    });
    render(withMode(<FaderSlot slot={slot} isPreviewing={false} onPreviewToggle={vi.fn()}
      onPreviewHoldStart={vi.fn()} onPreviewHoldEnd={vi.fn()} onGo={vi.fn()}
      onFaderChange={vi.fn()} onAssignFromDrag={vi.fn()} />));
    expect(screen.getByText("2/3")).toBeTruthy();
    expect(screen.getByText("3/3")).toBeTruthy();
    expect(screen.getByTitle("重复动作 · 第一次返场")).toBeTruthy();
    expect(screen.getByTitle("重复动作 · 第二次返场")).toBeTruthy();
    expect(screen.queryByText(/舞监左手位/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "F1 通道选项" }));
    expect(screen.getByText(/舞监左手位/)).toBeTruthy();
  });
  it("disables Ready for a repair-required sequence and exposes the warning reason", () => {
    const seqSlot = makeFaderSlot({
      index: 0,
      sequence: {
        id: 14,
        name: "空序列",
        durationMs: 0,
      },
    });
    const onGoSeq = vi.fn();

    render(
      withMode(
        <FaderSlot
          slot={seqSlot}
          repairMessage="动作序列无轨道，待修复"
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={onGoSeq}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );

    const seqGo = screen.getByRole("button", { name: /^F\d+ 准备$/ }) as HTMLButtonElement;
    expect(seqGo.disabled).toBe(true);
    expect(seqGo.getAttribute("aria-describedby")).toBeTruthy();
    const seqReason = document.getElementById(seqGo.getAttribute("aria-describedby")!);
    expect(seqReason?.textContent).toMatch(/待修复/);

    fireEvent.click(seqGo);
    expect(onGoSeq).not.toHaveBeenCalled();
  });

  it("keeps Ready enabled for healthy filled idle slots", () => {
    const onGo = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            sequence: {
              id: 15,
              name: "正常序列",
              durationMs: 2000,
            },
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={onGo}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    const ready = screen.getByRole("button", { name: /^F\d+ 准备$/ }) as HTMLButtonElement;
    expect(ready.disabled).toBe(false);
    fireEvent.click(ready);
    expect(onGo).toHaveBeenCalledTimes(1);
  });

  it("shows GO when the slot is ready", () => {
    const onGo = vi.fn();
    const onFaderChange = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            sequence: {
              id: 15,
              name: "正常序列",
              durationMs: 2000,
            },
            phase: "ready",
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={onGo}
          onFaderChange={onFaderChange}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    const go = screen.getByRole("button", { name: /GO/i }) as HTMLButtonElement;
    expect(go.disabled).toBe(false);
    const slider = screen.getByRole("slider", { name: "F1 速度" });
    expect(slider.getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onFaderChange).toHaveBeenCalledWith(101);
    fireEvent.click(go);
    expect(onGo).toHaveBeenCalledTimes(1);
  });

  it("keeps an empty channel addressable without showing playback or speed controls", () => {
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({ index: 0 })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    expect(screen.getByRole("group", { name: "F1" })).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("100%")).toBeNull();
    expect(document.querySelector("input[type='range']")).toBeNull();
  });

  it("shows the sequence name and percent, and locks the slider until ready", () => {
    const onFaderChange = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 2,
            faderValue: 120,
            sequence: { id: 15, name: "开幕A", durationMs: 2000 },
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={onFaderChange}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText("开幕A")).toBeTruthy();
    expect(screen.getByText("120%")).toBeTruthy();
    const slider = screen.getByRole("slider", { name: "F3 速度" });
    expect(slider.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onFaderChange).not.toHaveBeenCalled();
    expect(screen.queryByText("强制")).toBeNull();
  });

  it("shows the mapped speed and the top of a capped fader", () => {
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            phase: "ready",
            faderValue: 150,
            speedPercent: 125,
            maxSpeedPercent: 150,
            sequence: { id: 15, name: "开幕A", durationMs: 2000 },
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText("125%")).toBeTruthy();
    expect(screen.getByText("上限 150%")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "F1 速度" }).getAttribute("aria-valuenow")).toBe("150");
  });

  it("lets the slider move while the slot is running", () => {
    const onFaderChange = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            phase: "running",
            faderValue: 80,
            sequence: { id: 15, name: "开幕A", durationMs: 2000 },
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={onFaderChange}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    const slider = screen.getByRole("slider", { name: "F1 速度" });
    expect(slider.getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onFaderChange).toHaveBeenCalledWith(81);
  });

  it("shows 强制 only for a forced-trajectory sequence", () => {
    render(
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            sequence: { id: 15, name: "开幕A", durationMs: 2000, trajectoryMode: true },
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    expect(screen.getByText("强制")).toBeTruthy();
    expect(screen.getByText("F1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "预览 开幕A，强制轨迹" })).toBeTruthy();
  });

  it("shows safety in both states, loop only when enabled, and cancels ready from the mark popover", () => {
    const onCancelReady = vi.fn();
    const slot = makeFaderSlot({
      index: 0,
      phase: "ready",
      sequence: { id: 15, name: "开幕A", durationMs: 2000, loop: true, trajectoryMode: true },
    });
    const renderSlot = (safeGroup: boolean) =>
      withMode(
        <FaderSlot
          slot={{ ...slot, runOptions: { ...slot.runOptions, safeGroup } }}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onCancelReady={onCancelReady}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      );
    const { rerender } = render(renderSlot(true));

    expect(screen.getByText("安全组开启")).toBeTruthy();
    expect(screen.getByText("循环")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "F1 通道选项" }));
    expect((screen.getByRole("button", { name: "开启就近" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "开启反向" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "关闭安全组" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(renderSlot(false));
    expect(screen.getByText("安全组关闭")).toBeTruthy();
    expect((screen.getByRole("button", { name: "开启安全组" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消准备" }));
    expect(onCancelReady).toHaveBeenCalledTimes(1);
  });

  it("shows nearest and reverse from the slot options and only lets them change before ready", () => {
    const onRunOptionsChange = vi.fn();
    const renderSlot = (overrides: Partial<FaderSlotState>) =>
      withMode(
        <FaderSlot
          slot={makeFaderSlot({
            index: 0,
            phase: "idle",
            sequence: { id: 15, name: "开幕A", durationMs: 2000 },
            ...overrides,
          })}
          isPreviewing={false}
          onPreviewToggle={vi.fn()}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onRunOptionsChange={onRunOptionsChange}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      );
    const { rerender } = render(renderSlot({}));
    expect(screen.queryByText("就近")).toBeNull();
    expect(screen.queryByText("反向")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "F1 通道选项" }));
    fireEvent.click(screen.getByRole("button", { name: "开启安全组" }));
    fireEvent.click(screen.getByRole("button", { name: "开启就近" }));
    fireEvent.click(screen.getByRole("button", { name: "开启反向" }));
    expect(onRunOptionsChange).toHaveBeenNthCalledWith(1, { safeGroup: true });
    expect(onRunOptionsChange).toHaveBeenNthCalledWith(2, { nearest: true });
    expect(onRunOptionsChange).toHaveBeenNthCalledWith(3, { reverse: true });

    rerender(renderSlot({ runOptions: { nearest: true, reverse: true, safeGroup: true } }));
    expect(screen.getByTitle("就近")).toBeTruthy();
    expect(screen.getByTitle("反向")).toBeTruthy();

    rerender(renderSlot({ phase: "ready", runOptions: { nearest: true, reverse: true, safeGroup: true } }));
    expect((screen.getByRole("button", { name: "关闭安全组" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "关闭就近" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "关闭反向" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("FaderSlot sequence preview", () => {
  const filledSlot = () =>
    makeFaderSlot({
      index: 0,
      sequence: { id: 15, name: "开幕A", durationMs: 2000 },
    });

  const renderPreviewSlot = (overrides: {
    repairMessage?: string | null;
    isPreviewing?: boolean;
    onPreviewToggle?: () => void;
    onPreviewHoldStart?: () => void;
    onPreviewHoldEnd?: () => void;
  } = {}) => {
    const onPreviewToggle = overrides.onPreviewToggle ?? vi.fn();
    const onPreviewHoldStart = overrides.onPreviewHoldStart ?? vi.fn();
    const onPreviewHoldEnd = overrides.onPreviewHoldEnd ?? vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={filledSlot()}
          repairMessage={overrides.repairMessage}
          isPreviewing={overrides.isPreviewing ?? false}
          onPreviewToggle={onPreviewToggle}
          onPreviewHoldStart={onPreviewHoldStart}
          onPreviewHoldEnd={onPreviewHoldEnd}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    return { onPreviewToggle, onPreviewHoldStart, onPreviewHoldEnd };
  };

  it("previews only from the current cue name and disables it when repair is required", () => {
    const onPreviewToggle = vi.fn();
    const { rerender } = render(
      withMode(
        <FaderSlot
          slot={filledSlot()}
          isPreviewing={false}
          onPreviewToggle={onPreviewToggle}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );

    const preview = screen.getByRole("button", { name: "预览 开幕A" });
    expect(preview.getAttribute("aria-pressed")).toBe("false");
    expect(preview.textContent).toBe("开幕A");
    fireEvent.click(screen.getByRole("group", { name: "F1" }));
    expect(onPreviewToggle).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^F\d+ 准备$/ })).toBeTruthy();
    fireEvent.click(preview);
    expect(onPreviewToggle).toHaveBeenCalledTimes(1);

    rerender(
      withMode(
        <FaderSlot
          slot={filledSlot()}
          repairMessage="动作序列无轨道，待修复"
          isPreviewing={false}
          onPreviewToggle={onPreviewToggle}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    expect((screen.getByRole("button", { name: "预览 开幕A" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("long-press starts hold preview and suppresses the following click", () => {
    vi.useFakeTimers();
    const onPreviewToggle = vi.fn();
    const onPreviewHoldStart = vi.fn();
    const onPreviewHoldEnd = vi.fn();
    try {
      renderPreviewSlot({ onPreviewToggle, onPreviewHoldStart, onPreviewHoldEnd });
      const preview = screen.getByRole("button", { name: "预览 开幕A" });
      fireEvent.pointerDown(preview, { clientX: 10, clientY: 10 });
      vi.advanceTimersByTime(400);
      expect(onPreviewHoldStart).toHaveBeenCalledTimes(1);
      fireEvent.pointerUp(preview);
      expect(onPreviewHoldEnd).toHaveBeenCalledTimes(1);
      fireEvent.click(preview);
      expect(onPreviewToggle).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new pointerdown after leave-to-end-hold still toggles on click", () => {
    vi.useFakeTimers();
    const onPreviewToggle = vi.fn();
    const onPreviewHoldStart = vi.fn();
    const onPreviewHoldEnd = vi.fn();
    try {
      renderPreviewSlot({ onPreviewToggle, onPreviewHoldStart, onPreviewHoldEnd });
      const preview = screen.getByRole("button", { name: "预览 开幕A" });
      fireEvent.pointerDown(preview, { clientX: 10, clientY: 10 });
      vi.advanceTimersByTime(400);
      fireEvent.pointerLeave(preview);
      expect(onPreviewHoldEnd).toHaveBeenCalledTimes(1);
      fireEvent.pointerDown(preview, { clientX: 10, clientY: 10 });
      fireEvent.pointerUp(preview);
      fireEvent.click(preview);
      expect(onPreviewToggle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pointer move of 20px before 400ms cancels hold and still toggles on click", () => {
    vi.useFakeTimers();
    const onPreviewToggle = vi.fn();
    const onPreviewHoldStart = vi.fn();
    const onPreviewHoldEnd = vi.fn();
    try {
      renderPreviewSlot({ onPreviewToggle, onPreviewHoldStart, onPreviewHoldEnd });
      const preview = screen.getByRole("button", { name: "预览 开幕A" });
      fireEvent.pointerDown(preview, { clientX: 0, clientY: 0 });
      fireEvent.pointerMove(preview, { clientX: 20, clientY: 0 });
      vi.advanceTimersByTime(400);
      expect(onPreviewHoldStart).not.toHaveBeenCalled();
      fireEvent.pointerUp(preview);
      expect(onPreviewHoldEnd).not.toHaveBeenCalled();
      fireEvent.click(preview);
      expect(onPreviewToggle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Ready does not toggle preview", () => {
    const onPreviewToggle = vi.fn();
    const onGo = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={filledSlot()}
          isPreviewing={false}
          onPreviewToggle={onPreviewToggle}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={onGo}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /^F\d+ 准备$/ }));
    expect(onGo).toHaveBeenCalledTimes(1);
    expect(onPreviewToggle).not.toHaveBeenCalled();
  });

  it("fader slider does not toggle preview", () => {
    const onPreviewToggle = vi.fn();
    render(
      withMode(
        <FaderSlot
          slot={filledSlot()}
          isPreviewing={false}
          onPreviewToggle={onPreviewToggle}
          onPreviewHoldStart={vi.fn()}
          onPreviewHoldEnd={vi.fn()}
          onGo={vi.fn()}
          onFaderChange={vi.fn()}
          onAssignFromDrag={vi.fn()}
        />,
      ),
    );
    const slider = screen.getByRole("slider", { name: "F1 速度" });
    fireEvent.click(slider);
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onPreviewToggle).not.toHaveBeenCalled();
  });
});

describe("ExecArea launch guard", () => {
  beforeEach(() => {
    documentRef.current = makeDocument();
    faderSlotsRef.current = [
      makeFaderSlot({
        index: 0,
        sequence: {
          id: 14,
          name: "空序列",
          durationMs: 0,
        },
      }),
      makeFaderSlot({
        index: 1,
        sequence: {
          id: 15,
          name: "正常序列",
          durationMs: 2000,
        },
      }),
      ...Array.from({ length: 10 }, (_, idx) => makeFaderSlot({ index: idx + 2 })),
    ];
  });

  it("blocks launch for an empty sequence even when trigger is forced", async () => {
    render(withMode(<ExecArea />));

    const readyButtons = screen.getAllByRole("button", { name: /^F\d+ 准备$/ }) as HTMLButtonElement[];
    expect(readyButtons).toHaveLength(2);
    expect(readyButtons[0]!.disabled).toBe(true);
    expect(readyButtons[1]!.disabled).toBe(false);
    expect(within(screen.getByRole("group", { name: "F3" })).queryByRole("button")).toBeNull();

    fireEvent.click(readyButtons[1]!);
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(launchMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).toHaveBeenCalledWith(
      F2_KEY,
      15,
      "fp-15",
      expect.objectContaining({ startMode: "at-start", targetFrameMs: 2000, prepareTimeMs: 0 }),
      { 1: { h: 10, p: 0, y: 0 } },
      null,
      100,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(readyButtons[0]!);
    expect(launchMock).not.toHaveBeenCalled();

    expect(capturedTriggers.onTriggerSequence).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "force-seq-empty" }));
    expect(launchMock).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalled();
    expect(String(toastWarning.mock.calls[0]?.[0])).toMatch(/待修复|待编排|无目标|无轨道/);
  });

  it("blocks Ready and toasts when a member object is not coupled", () => {
    coupledObjectIdsRef.current = new Set();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(toastWarning).toHaveBeenCalledWith("未耦合");
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).not.toHaveBeenCalled();
  });

  it("blocks GO and toasts when a member object is not coupled", () => {
    coupledObjectIdsRef.current = new Set();
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, phase: "ready" } : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    expect(toastWarning).toHaveBeenCalledWith("未耦合");
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("Ready failure stays idle and does not launch", async () => {
    readySequenceMock.mockResolvedValueOnce({
      ok: false,
      toast: "warning",
      message: "动作序列校验失败，无法下载",
    });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalled();
    });
    expect(launchMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(clearSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    expect(toastWarning).toHaveBeenCalledWith("动作序列校验失败，无法下载");
    expect(markSlotReadyMock).not.toHaveBeenCalled();
  });

  it("GO uses the current fader value and launches only after Ready", async () => {
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1
        ? { ...slot, phase: "ready", faderValue: 150, preparedPoses: { 1: { h: 10, p: 0, y: 0 } } }
        : slot,
    );
    render(withMode(<ExecArea />));

    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      faderPercent: 400,
    });
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(launchMock).toHaveBeenCalledTimes(1);
    expect(launchMock.mock.calls[0]?.[0]).toMatchObject({
      kind: "sequence",
      name: "正常序列",
      durationMs: null,
      speedPercent: 400,
      source: { kind: "fader", slotIndex: 1, itemKey: F2_KEY },
    });
    expect(stopPreviewMock).toHaveBeenCalledTimes(1);
  });

  it("Ready sends the fader speed of that moment, capped by the speed range worked out first", async () => {
    resolveSequenceSpeedCapMock.mockReturnValueOnce({ ok: true, maxPercent: 70 });
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, faderValue: 80 } : slot,
    );
    render(withMode(<ExecArea />));

    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(readySequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      faderPercent: 70,
      maxSpeedPercent: 70,
    });
    expect(resolveSequenceSpeedCapMock.mock.invocationCallOrder[0]).toBeLessThan(
      readySequenceMock.mock.invocationCallOrder[0]!,
    );
    expect(markSlotReadyMock.mock.calls[0]?.slice(5)).toEqual([70, 70]);
  });

  it("forced GO keeps the speed sent at Ready even after the fader moved; non-forced follows the fader", async () => {
    const readySlot = (slot: FaderSlotState): FaderSlotState =>
      slot.index === 1
        ? {
            ...slot,
            phase: "ready",
            faderValue: 90,
            speedPercent: 90,
            readySpeedPercent: 60,
            preparedPoses: { 1: { h: 10, p: 0, y: 0 } },
          }
        : slot;
    const forcedDocument = makeDocument();
    forcedDocument.motion.actionSequences = forcedDocument.motion.actionSequences.map((sequence) =>
      sequence.id === 15 ? { ...sequence, trajectoryMode: true } : sequence,
    );
    documentRef.current = forcedDocument;
    faderSlotsRef.current = faderSlotsRef.current.map(readySlot);
    const view = render(withMode(<ExecArea />));

    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    await waitFor(() => {
      expect(launchMock).toHaveBeenCalledTimes(1);
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ sequenceId: 15, faderPercent: 60 });
    expect(launchMock.mock.calls[0]?.[0]).toMatchObject({ speedPercent: 60 });
    view.unmount();

    goSequenceMock.mockClear();
    launchMock.mockClear();
    documentRef.current = makeDocument();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    await waitFor(() => {
      expect(launchMock).toHaveBeenCalledTimes(1);
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ sequenceId: 15, faderPercent: 90 });
  });

  it("GO failure stays ready and does not launch", async () => {
    goSequenceMock.mockResolvedValueOnce({
      ok: false,
      toast: "error",
      message: "动作序列启动失败",
    });
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1
        ? { ...slot, phase: "ready", preparedPoses: { 1: { h: 10, p: 0, y: 0 } } }
        : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalled();
    });
    expect(launchMock).not.toHaveBeenCalled();
    expect(clearSlotReadyMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("动作序列启动失败");
  });

  it("blocks GO and a repeated cancellation until the PLC responds, then permits a retry", async () => {
    let rejectCancel!: (result: { ok: false; toast: "warning"; message: string }) => void;
    cancelPreparedSequenceMock.mockImplementationOnce(() => new Promise((resolve) => { rejectCancel = resolve; }));
    faderSlotsRef.current[1] = { ...faderSlotsRef.current[1]!, phase: "ready" };
    render(withMode(<ExecArea />));
    const cancel = () => {
      fireEvent.click(screen.getByRole("button", { name: "F2 通道选项" }));
      fireEvent.click(screen.getByRole("button", { name: "取消准备" }));
    };
    cancel();
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    cancel();
    expect(cancelPreparedSequenceMock).toHaveBeenCalledTimes(1);
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(clearSlotReadyMock).not.toHaveBeenCalled();
    rejectCancel({ ok: false, toast: "warning", message: "撤销失败" });
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("撤销失败"));
    cancel();
    await waitFor(() => expect(clearSlotReadyMock).toHaveBeenCalledWith(F2_KEY));
    expect(cancelPreparedSequenceMock).toHaveBeenCalledTimes(2);
  });

  it("marks the fader slot running while its card is locally stopped", () => {
    execCardsRef.current = [
      runningCard({
        id: "fader-stopped",
        source: { kind: "fader", slotIndex: 1, itemKey: F2_KEY },
        status: "stopped",
      }),
    ];
    render(withMode(<ExecArea />));
    expect(syncRunningSlotsMock).toHaveBeenLastCalledWith(new Set([F2_KEY]));
  });

  it("opens the start-pose dialog and waits for confirm before ready", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    expect(screen.getByText("正常序列 · 正向 · 非强制轨迹")).toBeTruthy();
    expect(screen.getByText("设备不在动作起点，开始前要先移回动作起点。也可以改选就近或指定位置。")).toBeTruthy();
    // 就近关：默认从头开始，就近和指定位置也能选
    expect(screen.getByRole("radio", { name: /^从头开始/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: /^就近接入/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("radio", { name: /^指定位置/ })).toBeTruthy();
    expect(screen.getByTestId("entry-transition-time").textContent).toMatch(/^\d+\.\d 秒$/);
    expect(screen.getByTestId("entry-run-time").textContent).toBe("0.0 秒");
    expect(screen.getByTestId("entry-total-time").textContent).toMatch(/^\d+\.\d 秒$/);
    expect(screen.getByText(/按 GO 时设备先移动到接入点/)).toBeTruthy();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认，从 2.0 秒开始" }));
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    const stored = markSlotReadyMock.mock.calls[0];
    expect(stored?.[0]).toBe(F2_KEY);
    expect(stored?.[1]).toBe(15);
    expect(stored?.[2]).toBe("fp-15");
    expect(stored?.[3]).toMatchObject({
      forced: false,
      targetFrameMs: 2000,
      members: expect.any(Array),
    });
    expect(stored?.[3].transitionSec).toBeGreaterThan(0);
    expect(stored?.[4]).toEqual({ 1: { h: 0, p: 0, y: 0 } });
    expect(readySequenceMock.mock.calls[0]?.[0]).toMatchObject({ sequenceId: 15, startPlan: stored?.[3] });
  });

  it("uses the slot nearest and reverse options in the start dialog", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, runOptions: { nearest: true, reverse: true, safeGroup: true } } : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("正常序列 · 反向 · 非强制轨迹")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^就近接入/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: /^从末尾开始/ })).toBeTruthy();
  });

  it("prepares a forced trajectory from off the curve with the algorithm's prepare time", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    documentRef.current!.motion.actionSequences[1]!.trajectoryMode = true;
    resolveSequenceSpeedCapMock.mockReturnValueOnce({ ok: true, maxPercent: 80 });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("正常序列 · 正向 · 强制轨迹")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    const confirm = screen.getByRole("button", { name: "确认，从 2.0 秒开始" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalledTimes(1);
    });
    const plan = markSlotReadyMock.mock.calls[0]?.[3];
    expect(plan).toMatchObject({ forced: true, startMode: "boundary", targetFrameMs: 2000 });
    expect(plan.prepareTimeMs).toBe(Math.ceil(plan.transitionSec * 1000));
    expect(plan.members[0].axes[0]).toMatchObject({ axis: "v1", from: 0, to: 10 });
    expect(markSlotReadyMock.mock.calls[0]?.[5]).toBe(80);
  });

  it("warns and limits the speed to 100% when the speed range fails", async () => {
    resolveSequenceSpeedCapMock.mockReturnValueOnce({
      ok: false,
      maxPercent: 100,
      message: "调速范围计算失败，速度最高 100%：几何参数无效",
    });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(toastWarning).toHaveBeenCalledWith("调速范围计算失败，速度最高 100%：几何参数无效");
    expect(markSlotReadyMock.mock.calls[0]?.[5]).toBe(100);
  });

  it("ignores a second confirm click before the dialog closes", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    const confirm = screen.getByRole("button", { name: /^确认，从/ });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
  });

  it("cancel closes the dialog and does not ready", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).not.toHaveBeenCalled();
  });

  it("shows the planner error and keeps confirm disabled", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    documentRef.current!.setup.controlledObjects[0]!.maxAxisVelocity = 0;
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("这个接入点用不了：有设备的速度参数为 0，无法计算移动")).toBeTruthy();
    expect(screen.getByText("原因：模型1的最大电机速度必须大于0")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^从头开始.*无法接入$/ })).toBeTruthy();
    expect((screen.getByRole("button", { name: "确认" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("blocks GO when the member left the prepared pose", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1
        ? { ...slot, phase: "ready", preparedPoses: { 1: { h: 10, p: 0, y: 0 } } }
        : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    expect(await screen.findByRole("heading", { name: "设备在准备后被移动过" })).toBeTruthy();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(launchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消准备" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(cancelPreparedSequenceMock).toHaveBeenCalledWith({
      actionId: 15,
      trajectoryMode: false,
      deviceId: [1],
    });
    expect(clearSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("re-prepares from the current position when the member left the prepared pose", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1
        ? { ...slot, phase: "ready", preparedPoses: { 1: { h: 10, p: 0, y: 0 } } }
        : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    expect(await screen.findByRole("heading", { name: "设备在准备后被移动过" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新准备" }));
    // 不在起点：撤掉准备后弹接入点选择
    expect(await screen.findByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    expect(clearSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    fireEvent.click(screen.getByRole("button", { name: /^确认，从/ }));
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("GO does not open the start-pose dialog", async () => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1
        ? { ...slot, phase: "ready", preparedPoses: { 1: { h: 0, p: 0, y: 0 } } }
        : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  const armStoppedChapter = (status: "stopped" | "paused" | "completed" = "stopped") => {
    nextSlotRef.current = { ...faderSlotsRef.current[1]!, itemKey: "ch-1#entry-next#15", index: 0, entryId: "entry-next" };
    execCardsRef.current = [
      {
        id: "card-stopped",
        kind: "sequence",
        name: "空序列",
        source: { kind: "fader", slotIndex: 0, itemKey: F1_KEY },
        durationMs: null,
        elapsedMs: 0,
        speedPercent: 80,
        status,
        startedAt: 0,
        emergencyStopped: false,
        sequenceId: 14,
        sequenceHandle: { actionId: 14 },
        trajectoryMode: false,
      },
    ];
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        {
          id: "ch-1",
          name: "章节 1",
          items: [
            { kind: "sequence", sequence: { id: 14, name: "空序列", durationMs: 0 } },
            { kind: "sequence", sequence: { id: 15, name: "正常序列", durationMs: 2000 } },
          ],
        },
      ],
    };
  };

  it("runs ready then go on the next sequence's fader slot", async () => {
    armStoppedChapter();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readySequenceMock).toHaveBeenCalledTimes(1);
    expect(readySequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      startPlan: {
        startMode: "at-start",
        direction: 1,
        targetFrameMs: 2000,
        transitionSec: 0,
        prepareTimeMs: 0,
        members: [expect.objectContaining({ objectId: 1 })],
      },
    });
    // 非强制三轴都随准备 Move 下发，已在位的轴原地保持
    const { axes } = readySequenceMock.mock.calls[0]![0].startPlan.members[0];
    expect(axes.map((move: { axis: string }) => move.axis)).toEqual(["v1", "v2", "v3"]);
    for (const move of axes) expect(move).toMatchObject({ from: move.to, joinVelocity: 0 });
    // 先释放上一条，再准备下一条；卡片在准备成功后移除，不再重复下发停止
    expect(releaseSequenceMock).toHaveBeenCalledWith({
      actionId: 14,
      trajectoryMode: false,
      deviceId: [],
    });
    expect(releaseSequenceMock.mock.invocationCallOrder[0]).toBeLessThan(
      readySequenceMock.mock.invocationCallOrder[0]!,
    );
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      faderPercent: 100,
      startPlan: (readySequenceMock.mock.calls[0]?.[0] as { startPlan?: unknown } | undefined)?.startPlan,
      maxSpeedPercent: null,
    });
    // 槽状态和手动操作 F2 一致：先“已准备”，GO 成功后转“启动”
    expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    expect(markSlotReadyMock.mock.calls[0]?.slice(0, 3)).toEqual(["ch-1#entry-next#15", 15, "fp-15"]);
    expect(clearSlotReadyMock).toHaveBeenCalledWith("ch-1#entry-next#15");
    expect(setSlotRunningMock).toHaveBeenCalledWith("ch-1#entry-next#15", true);
    expect(setSlotBusyMock).toHaveBeenCalledWith("ch-1#entry-next#15", true);
    expect(setSlotBusyMock).toHaveBeenLastCalledWith("ch-1#entry-next#15", false);
    expect(readySequenceMock.mock.invocationCallOrder[0]).toBeLessThan(markSlotReadyMock.mock.invocationCallOrder[0]!);
    expect(markSlotReadyMock.mock.invocationCallOrder[0]).toBeLessThan(closeMock.mock.invocationCallOrder[0]!);
    expect(goSequenceMock.mock.invocationCallOrder[0]).toBeLessThan(closeMock.mock.invocationCallOrder[0]!);
    expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "entry-next");
    expect(launchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { kind: "fader", slotIndex: 0, itemKey: "ch-1#entry-next#15" },
        sequenceId: 15,
        speedPercent: 100,
      }),
    );
    expect(launchMock.mock.calls[0]?.[0]?.source).not.toEqual({ kind: "program" });
    expect(screen.queryByRole("heading", { name: "当前未在准备位姿，请重新准备" })).toBeNull();
  });

  it("uses the next slot's fader value and run options", async () => {
    armStoppedChapter();
    nextSlotRef.current = { ...nextSlotRef.current!, faderValue: 60, runOptions: { nearest: false, reverse: true, safeGroup: true } };
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readySequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      safeGroup: 1,
      runDirection: false,
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      faderPercent: 60,
      reverse: true,
    });
    expect(launchMock).toHaveBeenCalledWith(
      expect.objectContaining({ source: { kind: "fader", slotIndex: 0, itemKey: "ch-1#entry-next#15" }, speedPercent: 60, reverse: true }),
    );
  });

  it("prepares the next entry from the channel controls and waits for its own GO", async () => {
    armStoppedChapter("completed");
    render(withMode(<ExecArea />));
    fireEvent.click(within(screen.getByRole("group", { name: "F1" })).getByRole("button", { name: "准备下一条" }));
    await waitFor(() => expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "entry-next"));
    expect(readySequenceMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("advances to a second reference to the same sequence without closing its reused task", async () => {
    armStoppedChapter();
    const slot = faderSlotsRef.current[1]!;
    faderSlotsRef.current[0] = { ...faderSlotsRef.current[0]!, sequence: slot.sequence };
    execCardsRef.current[0] = { ...execCardsRef.current[0]!, sequenceId: 15, sequenceHandle: { actionId: 15 } };
    render(withMode(<ExecArea />));
    fireEvent.click(within(screen.getByRole("group", { name: "F1" })).getByRole("button", { name: "执行下一条" }));
    await waitFor(() => expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "entry-next"));
    expect(launchMock).toHaveBeenCalledWith(expect.objectContaining({
      sequenceId: 15, source: { kind: "fader", slotIndex: 0, itemKey: "ch-1#entry-next#15" },
    }));
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("prepares the next slot again even when it is already ready", async () => {
    armStoppedChapter();
    nextSlotRef.current = { ...nextSlotRef.current!, phase: "ready" as const };
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    // 释放上一条会停掉已准备好的同一批物体，所以先释放再重新准备
    expect(releaseSequenceMock.mock.invocationCallOrder[0]).toBeLessThan(
      readySequenceMock.mock.invocationCallOrder[0]!,
    );
    expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
    expect(clearSlotReadyMock).toHaveBeenCalledWith("ch-1#entry-next#15");
    expect(launchMock).toHaveBeenCalledWith(
      expect.objectContaining({ source: { kind: "fader", slotIndex: 0, itemKey: "ch-1#entry-next#15" }, sequenceId: 15 }),
    );
  });

  it("keeps the stopped card and prepares nothing when releasing the previous action fails", async () => {
    armStoppedChapter();
    releaseSequenceMock.mockResolvedValueOnce({
      ok: false,
      toast: "error",
      message: "上一条动作释放失败：动作不存在",
    });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith("上一条动作释放失败：动作不存在");
    });
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    expect(setSlotBusyMock).toHaveBeenLastCalledWith("ch-1#entry-next#15", false);
  });

  it("does nothing while the next slot is busy or already running", () => {
    armStoppedChapter();
    nextSlotRef.current = { ...nextSlotRef.current!, phase: "running" as const };
    const { unmount } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    unmount();
    nextSlotRef.current = { ...nextSlotRef.current!, phase: "idle" as const, isBusy: true };
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("keeps the original queue position when there is no next sequence", () => {
    armStoppedChapter();
    nextSlotRef.current = { ...nextSlotRef.current!, sequence: null };
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("asks for the start pose before preparing the next sequence", async () => {
    armStoppedChapter();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(await screen.findByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    expect(screen.getByText(/确认后立即开始/)).toBeTruthy();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始运行，从 2.0 秒开始" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readySequenceMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
  });

  it("leaves the stopped card when the start-pose dialog is cancelled", async () => {
    armStoppedChapter();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(await screen.findByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("keeps the stopped card when the next sequence is not coupled", () => {
    armStoppedChapter();
    coupledObjectIdsRef.current = new Set();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(toastWarning).toHaveBeenCalledWith("未耦合");
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("keeps the stopped card when preparing the next sequence fails", async () => {
    armStoppedChapter();
    readySequenceMock.mockResolvedValueOnce({
      ok: false,
      toast: "warning",
      message: "动作序列校验失败，无法下载",
    });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(readySequenceMock).toHaveBeenCalled();
    });
    expect(closeMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalledWith("动作序列校验失败，无法下载");
  });

  it("keeps the current card and withdraws the next preparation when GO fails", async () => {
    armStoppedChapter();
    goSequenceMock.mockResolvedValueOnce({
      ok: false,
      toast: "error",
      message: "动作序列启动失败",
    });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalled();
    });
    expect(closeMock).not.toHaveBeenCalled();
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(launchMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock.mock.calls[0]?.slice(0, 2)).toEqual(["ch-1#entry-next#15", 15]);
    expect(clearSlotReadyMock).toHaveBeenCalledWith("ch-1#entry-next#15");
    expect(setSlotRunningMock).not.toHaveBeenCalledWith("ch-1#entry-next#15", true);
    expect(toastError).toHaveBeenCalledWith("动作序列启动失败");
  });

  it("runs the next sequence from a card that ended normally", async () => {
    armStoppedChapter("completed");
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(releaseSequenceMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
    expect(launchMock).toHaveBeenCalledWith(expect.objectContaining({ sequenceId: 15 }));
  });

  it("does not prepare the next sequence while the card is paused", () => {
    armStoppedChapter("paused");
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("does not prepare the next sequence when it is already a task", () => {
    armStoppedChapter();
    execCardsRef.current = [
      ...execCardsRef.current,
      {
        id: "card-next",
        kind: "sequence",
        name: "正常序列",
        source: { kind: "program" },
        durationMs: null,
        elapsedMs: 0,
        speedPercent: 100,
        status: "running",
        startedAt: 0,
        emergencyStopped: false,
        sequenceId: 15,
      },
    ];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-next" }));
    expect(readySequenceMock).not.toHaveBeenCalled();
  });
});

describe("ExecArea start entry choices", () => {
  beforeEach(() => {
    documentRef.current = makeDocument();
    // 10 → 50（0–1000ms）→ 10（1000–2000ms），原关键帧 0 / 1000 / 2000
    documentRef.current.motion.actionSequences[1]!.blocks = [
      { id: "start", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 0, pose: { v1: 10, v2: 0, v3: 0 } },
      { id: "peak", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 1000, pose: { v1: 50, v2: 0, v3: 0 } },
      { id: "ok-pose", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 } },
    ];
    faderSlotsRef.current = [
      makeFaderSlot({ index: 0, sequence: { id: 14, name: "空序列", durationMs: 0 } }),
      makeFaderSlot({
        index: 1,
        sequence: { id: 15, name: "正常序列", durationMs: 2000 },
        runOptions: { nearest: true, reverse: false, safeGroup: true },
      }),
      ...Array.from({ length: 10 }, (_, idx) => makeFaderSlot({ index: idx + 2 })),
    ];
  });

  const at = (h: number) => {
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h, p: 0, y: 0 } }];
  };
  const forced = () => {
    documentRef.current!.motion.actionSequences[1]!.trajectoryMode = true;
  };
  const preparedPlan = () => markSlotReadyMock.mock.calls[0]?.[3];
  const openDialog = async () => {
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  };

  it("readies without asking when nearest is on and the members sit at the start", async () => {
    at(10);
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(preparedPlan()).toMatchObject({ targetFrameMs: 0, startMode: "at-start" });
  });

  it("asks before starting mid-curve even when nothing has to move", async () => {
    // 强制就近找到成员正停着的 1000ms；非强制就近总是跳到下一关键帧，见下面的指定位置
    forced();
    at(50);
    await openDialog();
    expect(
      screen.getByText("设备正停在动作的 1.0 秒处，就近会从这里开始，跳过的部分不运行。也可以改选。"),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^就近接入/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("entry-transition-time").textContent).toBe("无需移动");
    expect(screen.getByTestId("entry-run-time").textContent).toBe("1.0 秒");
    expect(screen.getByText("跳过前 1.0 秒")).toBeTruthy();
    expect(screen.getByText("确认后准备，设备不会动；按 GO 时从 1.0 秒开始动作。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认，从 1.0 秒开始" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ targetFrameMs: 1000, nearest: true });
  });

  it("starts from the beginning instead of the nearest frame when the operator picks it", async () => {
    at(50);
    await openDialog();
    fireEvent.click(screen.getByRole("radio", { name: /^从头开始/ }));
    expect(screen.getByTestId("entry-run-time").textContent).toBe("2.0 秒");
    expect(screen.getByText("完整动作")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认，从 0.0 秒开始" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ targetFrameMs: 0, nearest: false, startMode: "boundary" });
    expect(preparedPlan().members[0].axes[0]).toMatchObject({ axis: "v1", from: 50, to: 10 });
    // 只是这一次：槽的就近开关不动
    expect(faderSlotsRef.current[1]!.runOptions.nearest).toBe(true);
  });

  it("starts a forced trajectory exactly at the specified time", async () => {
    forced();
    at(50);
    await openDialog();
    fireEvent.click(screen.getByRole("radio", { name: /^指定位置/ }));
    expect(screen.getByTestId("entry-specified-frame").textContent).toBe("1.0 秒");
    fireEvent.click(screen.getByRole("button", { name: "推后 0.1 秒" }));
    fireEvent.click(screen.getByRole("button", { name: "推后 0.1 秒" }));
    expect(screen.getByTestId("entry-specified-frame").textContent).toBe("1.2 秒");
    fireEvent.click(screen.getByRole("button", { name: "确认，从 1.2 秒开始" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ forced: true, targetFrameMs: 1200, nearest: true, startMode: "nearest" });
  });

  it("starts a non-forced action exactly at the specified time", async () => {
    at(50);
    await openDialog();
    // 成员正停在 1000ms 的折返点：非强制就近也从这里原地接入
    expect(screen.getByRole("button", { name: "确认，从 1.0 秒开始" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^指定位置/ }));
    expect(screen.getByTestId("entry-specified-frame").textContent).toBe("1.0 秒");
    // 往前一点：曲线还在往上，设备已经在前面，一条准备 Move 追不上
    fireEvent.click(screen.getByRole("button", { name: "提前 0.1 秒" }));
    expect(screen.getByTestId("entry-specified-frame").textContent).toBe("0.9 秒");
    expect(screen.getByText("这个接入点用不了：这个位置接不上，可换一个位置或改选从头开始")).toBeTruthy();
    // 往后一点：从折返点按原 Move 起步，正好在 1.1 秒带速接上
    fireEvent.click(screen.getByRole("button", { name: "推后 0.1 秒" }));
    fireEvent.click(screen.getByRole("button", { name: "推后 0.1 秒" }));
    expect(screen.getByTestId("entry-specified-frame").textContent).toBe("1.1 秒");
    fireEvent.click(screen.getByRole("button", { name: "确认，从 1.1 秒开始" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ forced: false, targetFrameMs: 1100, nearest: true, startMode: "nearest" });
    expect(preparedPlan().members[0].axes[0].joinVelocity).not.toBe(0);
  });

  it("recomputes from the live position when the members moved while the dialog was open", async () => {
    at(0);
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, runOptions: { nearest: false, reverse: false, safeGroup: true } } : slot,
    );
    const { rerender } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    at(5);
    rerender(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: /^确认，从/ }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.getByText("设备位置在弹窗打开后变了，已按现在的位置重新计算，请再确认一次。")).toBeTruthy();
    expect(readySequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^确认，从/ }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan().members[0].axes[0]).toMatchObject({ axis: "v1", from: 5, to: 10 });
  });
});

describe("ExecArea continue / reverse back", () => {
  beforeEach(() => {
    documentRef.current = makeDocument();
    // 两段原动作：10 → 50（0–1000ms）→ 10（1000–2000ms）。成员停在 10，就近只在 runTime 所在的原段里找
    documentRef.current.motion.actionSequences[1]!.blocks = [
      { id: "start", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 0, pose: { v1: 10, v2: 0, v3: 0 } },
      { id: "peak", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 1000, pose: { v1: 50, v2: 0, v3: 0 } },
      { id: "ok-pose", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 } },
    ];
    faderSlotsRef.current = [
      makeFaderSlot({ index: 0, sequence: { id: 14, name: "空序列", durationMs: 0 } }),
      makeFaderSlot({
        index: 1,
        sequence: { id: 15, name: "正常序列", durationMs: 2000 },
        faderValue: 150,
        runOptions: { nearest: false, reverse: false, safeGroup: true },
      }),
      ...Array.from({ length: 10 }, (_, idx) => makeFaderSlot({ index: idx + 2 })),
    ];
  });

  const forced = () => {
    documentRef.current!.motion.actionSequences[1]!.trajectoryMode = true;
  };

  const armCard = (overrides: Partial<ExecCard> = {}) => {
    execCardsRef.current = [
      {
        id: "card-stopped",
        kind: "sequence",
        name: "正常序列",
        source: { kind: "fader", slotIndex: 1, itemKey: F2_KEY },
        durationMs: null,
        elapsedMs: 0,
        speedPercent: 80,
        status: "stopped",
        startedAt: 0,
        emergencyStopped: false,
        sequenceId: 15,
        sequenceHandle: { actionId: 15, deviceId: [1] },
        trajectoryMode: documentRef.current!.motion.actionSequences[1]!.trajectoryMode,
        totalMs: 2000,
        run: { state: 3, loopCount: 1, loopCountSet: 1, runTimeMs: 1500, reportedAt: 0 },
        ...overrides,
      },
    ];
  };

  const readyArgs = () =>
    readySequenceMock.mock.calls[0]?.[0] as unknown as {
      sequenceId: number;
      safeGroup: number;
      runDirection: boolean;
      startPlan: Record<string, unknown>;
    };

  it("继续 searches the segment of the card's runTime with nearest on and runs on in the same direction", async () => {
    forced();
    armCard();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 动作已经停下了，不再下发停止 / 释放
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readyArgs()).toMatchObject({
      sequenceId: 15,
      safeGroup: 1,
      runDirection: true,
      startPlan: { nearest: true, direction: 1, targetFrameMs: 2000, startMode: "at-start" },
    });
    // 速度沿用卡上的，不是推子
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({
      sequenceId: 15,
      faderPercent: 80,
      reverse: false,
      startPlan: readyArgs().startPlan,
    });
    expect(launchMock).toHaveBeenCalledWith(
      expect.objectContaining({ source: { kind: "fader", slotIndex: 1, itemKey: F2_KEY }, sequenceId: 15, reverse: false }),
    );
    // 沿用原来的卡片，槽上保存的就近 / 反向不动
    expect(closeMock).not.toHaveBeenCalled();
    expect(setSlotRunOptionsMock).not.toHaveBeenCalled();
    expect(setSlotBusyMock).toHaveBeenCalledWith(F2_KEY, true);
    expect(setSlotBusyMock).toHaveBeenLastCalledWith(F2_KEY, false);
  });

  it("反向回 searches the segment of the card's runTime and runs back in reverse", async () => {
    forced();
    armCard();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs()).toMatchObject({
      runDirection: false,
      startPlan: { nearest: true, direction: -1, targetFrameMs: 2000 },
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ reverse: true, faderPercent: 80 });
    expect(launchMock).toHaveBeenCalledWith(expect.objectContaining({ reverse: true }));
    expect(setSlotRunOptionsMock).not.toHaveBeenCalled();
  });

  it("reverses relative to the card: 反向回 on a reverse run goes forward, 继续 keeps reverse", async () => {
    forced();
    armCard({ reverse: true });
    const { unmount } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ reverse: false });
    unmount();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(2);
    });
    expect(goSequenceMock.mock.calls[1]?.[0]).toMatchObject({ reverse: true });
  });

  it("pulls a runTime from before the first motion into the action instead of failing", async () => {
    forced();
    // 只有 2000ms 一个位姿：曲线从 2000ms 开始，runTime 1500 早于它
    documentRef.current!.motion.actionSequences[1]!.blocks = [
      { id: "ok-pose", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 } },
    ];
    armCard();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, direction: 1, targetFrameMs: 2000 });
  });

  it("passes a reverse run's runTime through as the original curve frame", async () => {
    forced();
    armCard({ reverse: true });
    const { unmount } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    // runTime 就是原曲线帧：1500 在 [1000, 2000]，换算成 500 就会落到 [0, 1000]
    expect(readyArgs()).toMatchObject({
      runDirection: false,
      startPlan: { nearest: true, direction: -1, targetFrameMs: 2000 },
    });
    unmount();
    readySequenceMock.mockClear();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(2);
    });
    expect(readyArgs()).toMatchObject({
      runDirection: true,
      startPlan: { nearest: true, direction: 1, targetFrameMs: 2000 },
    });
  });

  it("picks the original segment from the runTime: a stop in the first segment joins there", async () => {
    forced();
    armCard({ run: { state: 3, loopCount: 1, loopCountSet: 1, runTimeMs: 500, reportedAt: 0 } });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, direction: 1, targetFrameMs: 0 });
  });

  it("continues a non-forced action from the next keyframe after the runTime", async () => {
    armCard();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, direction: 1, targetFrameMs: 2000 });
  });

  it("reverse-backs a card that ended normally", async () => {
    forced();
    armCard({ status: "completed", run: { state: 3, loopCount: 1, loopCountSet: 1, runTimeMs: 2000, reportedAt: 0 } });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ direction: -1, targetFrameMs: 2000 });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ reverse: true });
  });

  it("asks before moving members that left the trajectory, then prepares from the runTime", async () => {
    forced();
    armCard();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^从停下处继续/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("停下处 1.5 秒")).toBeTruthy();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始运行，从 2.0 秒开始" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, targetFrameMs: 2000, startMode: "nearest" });
    expect(goSequenceMock.mock.calls[0]?.[0]).toMatchObject({ reverse: false, faderPercent: 80 });
  });

  it("warns when the action has no fader slot on the current page", () => {
    armCard();
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, sequence: null } : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    expect(toastWarning).toHaveBeenCalledWith("请切换到该任务所属章节再操作");
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("does nothing while the slot is busy or the PLC still reports the action", () => {
    armCard({ plcActive: true });
    const { unmount } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    unmount();
    armCard();
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, isBusy: true } : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("drops the prepared plan when GO fails, so the slot cannot GO it later", async () => {
    forced();
    armCard();
    goSequenceMock.mockResolvedValueOnce({ ok: false, toast: "error", message: "动作启动失败：PLC 拒绝" } as never);
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-back" }));
    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith("动作启动失败：PLC 拒绝");
    });
    expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    expect(clearSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    expect(launchMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("keeps the fader slot running while its card has ended", () => {
    armCard({ status: "completed" });
    render(withMode(<ExecArea />));
    expect(syncRunningSlotsMock).toHaveBeenLastCalledWith(new Set([F2_KEY]));
  });
});

describe("ExecArea running slots across chapters", () => {
  // 两个章节放同样的序列，F1–F4 依次挂 15、16、15、16；
  // 节目里在运行的是第 1 章节第 1 项（序列 15）和第 2 章节第 4 项（序列 16）
  const chapterPage = (chapterId: string): PageItems => ({
    chapterId,
    startIndex: 0,
    sequences: [15, 16, 15, 16].map((id) => ({
      kind: "sequence" as const,
      sequence: { id, name: id === 15 ? "正常序列" : "指令序列", durationMs: 2000 },
    })),
  });

  const faderCard = (chapterId: string, slotIndex: number, sequenceId: number): ExecCard => ({
    id: `card-${chapterId}-${slotIndex}`,
    kind: "sequence",
    name: String(sequenceId),
    source: { kind: "fader", slotIndex, itemKey: programItemKey(chapterId, slotIndex, sequenceId) },
    durationMs: null,
    elapsedMs: 0,
    speedPercent: 100,
    status: "running",
    startedAt: 0,
    emergencyStopped: false,
    sequenceId,
    sequenceHandle: { actionId: sequenceId },
  });

  const onChapter = (chapterId: string) =>
    withMode(
      <ExecutorSlotsProvider
        pageItems={chapterPage(chapterId)}
        sequenceFingerprints={{ 14: "fp-14", 15: "fp-15", 16: "fp-16" }}
      >
        <ExecArea />
      </ExecutorSlotsProvider>,
    );

  /** 运行中的推子槽按钮显示 GO 且不可按；未准备的显示 Ready */
  const runningSlots = () =>
    ["F1", "F2", "F3", "F4"].filter((label) => {
      return within(screen.getByRole("group", { name: label })).queryByRole("button", { name: "停止" }) !== null;
    });

  beforeEach(() => {
    realSlotsRef.current = true;
    documentRef.current = makeDocument();
    execCardsRef.current = [faderCard("ch-1", 0, 15), faderCard("ch-2", 3, 16)];
  });

  it("shows only the open chapter's running items and follows chapter switches", () => {
    const { rerender } = render(onChapter("ch-1"));
    expect(runningSlots()).toEqual(["F1"]);
    fireEvent.click(screen.getByRole("button", { name: "停止 F4 16" }));
    expect(stopCardMock).toHaveBeenCalledWith("card-ch-2-3");
    // 同序列在第 1 章节第 4 项上，但运行的是第 2 章节那一项
    expect(screen.getByRole("button", { name: "F4 准备" })).toBeTruthy();

    rerender(onChapter("ch-2"));
    expect(runningSlots()).toEqual(["F4"]);
    expect(screen.getByRole("button", { name: "F1 准备" })).toBeTruthy();

    rerender(onChapter("ch-1"));
    expect(runningSlots()).toEqual(["F1"]);
  });

  it("clears only the chapter item whose card ended", () => {
    const { rerender } = render(onChapter("ch-2"));
    expect(runningSlots()).toEqual(["F4"]);

    // 第 1 章节那张卡关掉了（在别的章节上看着）
    execCardsRef.current = [faderCard("ch-2", 3, 16)];
    rerender(onChapter("ch-2"));
    expect(runningSlots()).toEqual(["F4"]);

    rerender(onChapter("ch-1"));
    expect(runningSlots()).toEqual([]);
  });
});

describe("章节通道动作状态", () => {
  it("derives hasWarning/warningMessage from authoritative document", () => {
    documentRef.current = makeDocument();
    programState.current = {
      id: "program-a", name: "节目 A", chapters: [
        { id: "ch-1", name: "章节 1", items: [emptySequenceItem, okSequenceItem] },
      ],
    };
    render(withMode(<ProgramPanel variant="control" />));

    const emptySeqRow = screen.getByRole("treeitem", { name: /空序列/i });
    expect(emptySeqRow.getAttribute("aria-label")).toMatch(/待修复|待编排|无轨道/);
    expect(emptySeqRow.getAttribute("title")).toMatch(/待修复|待编排|无轨道/);

    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    const okSeqRow = screen.getByRole("treeitem", { name: /^正常序列$/i });
    expect(okSeqRow.getAttribute("aria-label")).toBe("正常序列");
    expect(okSeqRow.getAttribute("title")).toBeFalsy();
  });
});

describe("program panel launch guards", () => {
  beforeEach(() => {
    documentRef.current = makeDocument();
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        {
          id: "ch-1",
          name: "章节 1",
          items: [emptySequenceItem, okSequenceItem],
        },
      ],
    };
    actionBuilderState.current.programs = [
      {
        id: "program-a",
        name: "节目 A",
        type: "program",
        children: [
          {
            id: "ch-1",
            name: "章节 1",
            type: "chapter",
            children: [
              { id: "14", name: "空序列", type: "sequence" },
              { id: "15", name: "正常序列", type: "sequence" },
            ],
          },
        ],
      },
    ];
  });

  it("console ProgramPanel does not launch on double-click", async () => {
    render(withMode(<ProgramPanel variant="control" />));
    expect(
      screen.getByLabelText(/节目引用空动作序列「14」，待修复/),
    ).toBeTruthy();

    fireEvent.doubleClick(screen.getByRole("treeitem", { name: /空序列/i }));
    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    fireEvent.doubleClick(screen.getByRole("treeitem", { name: /^正常序列$/i }));
    await waitFor(() => {
      expect(screen.getByRole("treeitem", { name: /^正常序列$/i })).toBeTruthy();
    });
    expect(launchMock).not.toHaveBeenCalled();
    expect(startLocalAuthoredSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("control ProgramPanel row click toggles sequence preview", () => {
    render(withMode(<ProgramPanel variant="control" />));
    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    fireEvent.click(screen.getByRole("treeitem", { name: /^正常序列$/i }));
    expect(togglePreviewMock).toHaveBeenCalledWith(15);
  });

  it("action-builder ProgramPanel previews instead of launching a task", () => {
    render(withMode(<ProgramPanel variant="authoring" />));
    expect(
      screen.getByLabelText(/节目引用空动作序列「14」，待修复/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /运行 / })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    fireEvent.click(screen.getByText("正常序列"));
    expect(togglePreviewMock).toHaveBeenCalledWith(15);
    expect(launchMock).not.toHaveBeenCalled();
    expect(startLocalAuthoredSequenceMock).not.toHaveBeenCalled();
  });
});

describe("warning UI accessibility", () => {
  it("marks ContentLibrary empty rows with accessible warning", () => {
    render(withMode(<ContentLibraryPanel />));
    expect(screen.getAllByText("待修复").length).toBeGreaterThan(0);
    const emptySequenceRow = screen.getByRole("button", { name: "空序列，待修复" });
    expect(emptySequenceRow.getAttribute("aria-label")).toMatch(/待修复/);
    expect(within(emptySequenceRow).getByText("待修复").className).toMatch(/text-warning/);
  });
});

const runningCard = (overrides: Partial<ExecCard>): ExecCard => ({
  id: "card",
  kind: "sequence",
  name: "Item",
  source: { kind: "program" },
  durationMs: 1000,
  elapsedMs: 0,
  speedPercent: 100,
  status: "running",
  startedAt: 0,
  emergencyStopped: false,
  ...overrides,
});

describe("execution cards", () => {
  it("empty state no longer mentions program double-click", () => {
    render(<ExecEmptyState />);
    expect(screen.getByText("暂无活跃任务")).toBeTruthy();
    expect(screen.queryByText(/双击节目/)).toBeNull();
    expect(screen.getByText(/Executor 槽位/)).toBeTruthy();
  });
  it("keeps a sequence card running after wall-clock exceeds 编排时长", () => {
    const authoredSequenceMs = 2000;
    const sequenceCard = runningCard({
      id: "seq-card",
      kind: "sequence",
      name: "正常序列",
      durationMs: null,
    });

    const next = advanceRunningCards([sequenceCard], authoredSequenceMs + 500);
    expect(next).toBeTruthy();
    const sequence = next!.find((card) => card.kind === "sequence");
    expect(sequence?.status).toBe("running");
    expect(sequence?.elapsedMs).toBe(authoredSequenceMs + 500);
  });

  it("stop calls action stop and skipNext does not", async () => {
    const { ExecCardsProvider, useExecCards: useRealExecCards } = await vi.importActual<
      typeof import("../../hooks/use-exec-cards")
    >("../../hooks/use-exec-cards");

    const Probe = () => {
      const { launch, stop, skipNext, close, cards } = useRealExecCards();
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              launch({
                kind: "sequence",
                name: "正常序列",
                durationMs: null,
                source: { kind: "program" },
                sequenceId: 15,
                sequenceHandle: { actionId: 9 },
                trajectoryMode: true,
              })
            }
          >
            launch-seq
          </button>
          {cards.map((card) => (
            <div key={card.id}>
              <span>{card.status}</span>
              <button type="button" onClick={() => stop(card.id)}>
                stop
              </button>
              <button type="button" onClick={() => skipNext(card.id)}>
                skip
              </button>
              <button type="button" onClick={() => close(card.id)}>
                close
              </button>
            </div>
          ))}
        </div>
      );
    };

    render(
      <ExecCardsProvider>
        <Probe />
      </ExecCardsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "launch-seq" }));
    expect(screen.getByText("running")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "skip" }));
    expect(stopSequenceMock).not.toHaveBeenCalled();
    expect(screen.getByText("running")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "stop" }));
    expect(stopSequenceMock).toHaveBeenCalledWith(
      { actionId: 9, trajectoryMode: true, deviceId: [] },
      localSequenceTransport,
    );
    // 停止后先是停止中，PLC 不再上报才算真正停下来；之前不能关闭
    expect(screen.getByText("stopping")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(screen.getByText("stopping")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("stopped")).toBeTruthy(), { timeout: 2000 });
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(screen.queryByText("stopped")).toBeNull();
  });
});
