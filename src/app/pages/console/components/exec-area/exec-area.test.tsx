// @vitest-environment jsdom
import {
  act,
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
import { getManualHoldIds, setManualHold } from "@/app/hot-standby/manual-hold-registry";
import { TestPermissionsProvider } from "@/app/auth/permissions";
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
import { ConsoleModeProvider, useConsoleMode } from "../../hooks/use-console-mode";
import { SignalExecutorContext, type SignalExecutor } from "../../hooks/external-signals";
import * as plcRuntime from "../../hooks/plc-runtime-provider";
import { testSessions } from "../../hooks/plc-sessions.fixture";
import type { ExecCard } from "../../hooks/use-exec-cards";
import type { useChannelTransition } from "../../hooks/use-channel-transition";
import type { PageItems } from "../../hooks/program-context";
import {
  ExecutorSlotsProvider,
  programItemKey,
  type FaderSlotState,
} from "../../hooks/use-executor-slots";
import type { ChapterItem, Program } from "../program-panel/program-data";
import { FaderSlot } from "./executors/fader-slot";
import { beginAllStop, executionGeneration } from "../../hooks/all-stop-generation";

const {
  toastWarning,
  toastError,
  launchMock,
  stopSequenceMock,
  transitionMock,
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
  originSlotRef,
  heldSlotRef,
  invalidateSlotReadyMock,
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
  transitionMock: {
    useReal: false,
    run: vi.fn<ReturnType<typeof useChannelTransition>["run"]>(async ({ beforeMove }) => beforeMove()),
    active: null as ReturnType<typeof useChannelTransition>["active"],
    stop: vi.fn(),
  },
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
    completed: new Map<string, import("../../hooks/use-exec-cards").FaderCompletion>(),
  },
  closeMock: vi.fn(),
  selectChannelEntryMock: vi.fn(),
  stopCardMock: vi.fn(),
  nextSlotRef: { current: null as FaderSlotState | null },
  originSlotRef: { current: null as FaderSlotState | null },
  heldSlotRef: { current: null as FaderSlotState | null },
  invalidateSlotReadyMock: vi.fn(),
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
      live?: boolean;
      modelStatus?: number | null;
      positions: { h?: number; p?: number; y?: number } | null;
    }>,
  },
  capturedTriggers: {
    onTriggerSequence: null as null | ((slotIndex: number, sequenceId: number) => void),
  },
  programState: {
    selectedChapterId: null as string | null,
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

vi.mock("../../hooks/use-channel-transition", async (importActual) => {
  const actual = await importActual<typeof import("../../hooks/use-channel-transition")>();
  return {
    useChannelTransition: () => transitionMock.useReal ? actual.useChannelTransition() : transitionMock,
  };
});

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
      completedByItem: execCardsRef.completed,
      forgetCompletion: (itemKey: string) => execCardsRef.completed.delete(itemKey),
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
      adjacentFaderSlot: (slot: FaderSlotState, direction: number) => direction === 1 && slot.itemKey === originSlotRef.current?.itemKey
        ? nextSlotRef.current : direction === -1 && slot.itemKey === nextSlotRef.current?.itemKey ? originSlotRef.current : null,
      slotForProgramItem: (key: string) => [originSlotRef.current, nextSlotRef.current, ...faderSlotsRef.current].find(slot => slot?.itemKey === key),
      preparedSlotForChannel: (slot: FaderSlotState) => heldSlotRef.current?.index === slot.index ? heldSlotRef.current : undefined,
      invalidateSlotReady: invalidateSlotReadyMock,
      occupiedSlotForSequence: (id: number, key: string, held?: string) => faderSlotsRef.current.some((slot) => slot.itemKey !== key && slot.itemKey !== held && slot.sequence?.id === id && (slot.isBusy || slot.phase === "ready")),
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

vi.mock("../../hooks/use-program", () => ({
  useProgram: () => ({
    program: programState.current,
    selectChannelEntry: selectChannelEntryMock,
    moveItemToChannel: vi.fn(),
    reorderItemInChapter: vi.fn(),
    moveItemAcrossChapter: vi.fn(),
    currentChapterId: programState.selectedChapterId ?? programState.current.chapters[0]?.id ?? "ch-1",
    currentPageIndex: 0,
    setCurrentChapter: (id: string) => { programState.selectedChapterId = id; },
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
          <button type="button" onClick={() => props.onNavigateChannel(0, 1)}>force-next</button>
          <button type="button" onClick={() => props.onNavigateChannel(0, { itemKey: nextSlotRef.current!.itemKey })}>pick-next</button>
          <button type="button" onClick={() => props.onNavigateChannel(0, -1)}>force-prev</button>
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

vi.mock("../../hooks/use-edit-sequence", () => ({ useEditSequence: () => null }));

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
    snapshots: snapshotsRef.current.map(row => ({
      live: true, modelStatus: coupledObjectIdsRef.current.has(row.descriptor.id) ? 16 : 2, ...row,
    })),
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
const slotKey = (index: number, sequenceId: number | null) => programItemKey("ch-1", sequenceId === null ? index : `entry-${index}`, sequenceId);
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
          // 带一条指令就不是单帧，下面测的是多帧的准备和过渡
          {
            id: "ok-enable",
            kind: "instruction",
            presetId: "set-enabled",
            objectId: FIXTURE_OBJECT_ID,
            atMs: 2000,
            instr: { enabled: true },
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
              { kind: "sequence", refId: 14, entryId: "entry-0", channelIndex: 0 },
              { kind: "sequence", refId: 15, entryId: "entry-1", channelIndex: 1 },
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
  kind: "sequence", entryId: "entry-0", channelIndex: 0,
  sequence: { id: 14, name: "空序列", durationMs: 0 },
};
const okSequenceItem: ChapterItem = {
  kind: "sequence", entryId: "entry-1", channelIndex: 1,
  sequence: { id: 15, name: "正常序列", durationMs: 2000 },
};

afterEach(() => {
  cleanup();
  if (transitionMock.useReal) vi.unstubAllGlobals();
  transitionMock.useReal = false;
  transitionMock.run.mockClear();
  transitionMock.active = null;
  transitionMock.stop.mockClear();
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
  execCardsRef.completed.clear();
  realSlotsRef.current = false;
  closeMock.mockClear();
  selectChannelEntryMock.mockReset();
  stopCardMock.mockClear();
  nextSlotRef.current = null;
  originSlotRef.current = null;
  heldSlotRef.current = null;
  invalidateSlotReadyMock.mockClear();
  coupledObjectIdsRef.current = new Set([1]);
  capturedTriggers.onTriggerSequence = null;
  programState.selectedChapterId = null;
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
      refId: 99, entryId: "broken", channelIndex: 2,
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
  it("focuses a prepared entry as the physical Go target without launching it", () => {
    const onGo = vi.fn();
    const slot = makeFaderSlot({ index: 11, sequence: { id: 15, name: "返场", durationMs: 2000 } });
    const view = (entry: FaderSlotState, hardwareOnline = true) => withMode(
      <FaderSlot slot={entry} hardwareOnline={hardwareOnline} isPreviewing={false} onPreviewToggle={vi.fn()}
        onPreviewHoldStart={vi.fn()} onPreviewHoldEnd={vi.fn()} onGo={onGo}
        onFaderChange={vi.fn()} onAssignFromDrag={vi.fn()} />,
    );
    const { rerender } = render(view(slot));
    const target = () => screen.getByRole("button", { name: "选为执行键目标：F12 返场" }) as HTMLButtonElement;
    expect(target().disabled).toBe(true);
    rerender(view({ ...slot, phase: "ready" }));
    target().focus();
    fireEvent.click(target());
    expect(document.activeElement?.getAttribute("data-panel-go-target")).toBe(slot.itemKey);
    expect(onGo).not.toHaveBeenCalled();
    rerender(view({ ...slot, itemKey: "another-entry", phase: "ready" }));
    expect(document.activeElement?.getAttribute("data-panel-go-target")).toBeNull();
    rerender(view(slot, false));
    expect(screen.queryByRole("button", { name: "选为执行键目标：F12 返场" })).toBeNull();
  });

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
    expect(screen.queryByText("3/3")).toBeNull();
    expect(screen.getByTitle("重复动作 · 第一次返场")).toBeTruthy();
    const upcoming = screen.getByTitle("下一条 · 重复动作 · 第二次返场");
    expect(within(upcoming).getByText("重复动作")).toBeTruthy();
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

describe("外部信号 GO", () => {
  const sessions = testSessions({ 1: [1, 2] }, { 1: {} });
  const executor = { current: null as SignalExecutor | null };
  const consoleView = (children: ReactNode = <ExecArea />) =>
    withMode(<SignalExecutorContext.Provider value={executor}>{children}</SignalExecutorContext.Provider>);
  const target = { programId: "program-a", chapterId: "ch-1", entryId: "entry-1", sequenceId: 15 };
  const hit = (patch: Partial<typeof target> = {}, timestamp = Date.now()) =>
    executor.current!({ ...target, ...patch }, { messageId: "event-1", ruleId: 1, ruleSetId: "set", timestamp });

  beforeEach(() => {
    vi.spyOn(plcRuntime, "usePlcSessions").mockReturnValue(sessions);
    documentRef.current = makeDocument();
    faderSlotsRef.current = [makeFaderSlot({ index: 0 }), makeFaderSlot({
      index: 1, sequence: okSequenceItem.sequence, phase: "ready",
      readySessions: sessions.current, members: [1],
      readyConfirmation: { at: Date.now(), stopGeneration: executionGeneration()! },
      preparedPoses: { 1: { h: 10, p: 0, y: 0 } },
    })];
  });

  afterEach(() => {
    vi.mocked(plcRuntime.usePlcSessions).mockRestore();
    setManualHold("test-signal", null);
  });

  it("真实准备之后只启动绑定的当前条目，沿用准备参数并登记一次任务卡", async () => {
    realSlotsRef.current = true;
    readySequenceMock.mockImplementationOnce(async () => ({
      ok: true as const, name: "正常序列", sequenceHandle: { actionId: 15 }, fingerprint: "fp-15",
      speedPercent: 100, plcConfirmed: true,
    }));
    render(consoleView(
      <ExecutorSlotsProvider pageItems={{ chapterId: "ch-1", startIndex: 0, sequences: [okSequenceItem] }}
        sequenceFingerprints={{ 15: "fp-15" }}><ExecArea /></ExecutorSlotsProvider>,
    ));
    expect((await hit()).status).toBe("skipped");
    expect(readySequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await screen.findByRole("button", { name: "F2 GO" });
    await act(async () => { expect(await hit()).toEqual({ status: "started" }); });
    expect(goSequenceMock).toHaveBeenCalledWith(expect.objectContaining({
      sequenceId: 15, requirePlcAck: true, startPlan: expect.objectContaining({ startMode: "at-start" }),
    }));
    expect(launchMock).toHaveBeenCalledWith(expect.objectContaining({ source: { kind: "fader", itemKey: F2_KEY, slotIndex: 1 } }));
    expect((await hit()).status).toBe("skipped");
    expect(goSequenceMock).toHaveBeenCalledOnce();
    expect(readySequenceMock).toHaveBeenCalledOnce();
  });

  it("不换节目、章节、条目，也不启动未准备、仅占用或已运行的条目", async () => {
    const view = render(consoleView());
    for (const change of [{ programId: "else" }, { chapterId: "else" }, { entryId: "else" }, { sequenceId: 14 }]) {
      expect((await hit(change)).status).toBe("skipped");
    }
    for (const phase of ["idle", "running"] as const) {
      faderSlotsRef.current[1] = { ...faderSlotsRef.current[1], phase, hasHeldPreparation: true };
      view.rerender(consoleView());
      expect((await hit()).status).toBe("skipped");
    }
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("准备前命中、手动占用、设备位置变化、主控掉线、切过仿真和总停后均跳过，不弹窗不补跑", async () => {
    const view = render(consoleView());
    expect((await hit({}, 1)).status).toBe("skipped");
    setManualHold("test-signal", [1]);
    expect((await hit()).status).toBe("skipped");
    setManualHold("test-signal", null);
    const original = snapshotsRef.current;
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 200 } }];
    view.rerender(consoleView());
    expect((await hit()).status).toBe("skipped");
    expect(screen.queryByRole("button", { name: "重新准备" })).toBeNull();
    snapshotsRef.current = original;
    for (const usable of [{}, { 1: { basis: "切过仿真" } }]) {
      vi.mocked(plcRuntime.usePlcSessions).mockReturnValue(testSessions({ 1: [1, 2] }, usable));
      view.rerender(consoleView());
      expect((await hit()).status).toBe("skipped");
    }
    vi.mocked(plcRuntime.usePlcSessions).mockReturnValue(sessions);
    view.rerender(consoleView());
    beginAllStop()();
    expect((await hit()).status).toBe("skipped");
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("未耦合、无权限或锁屏时拒绝", async () => {
    const Lock = () => <button onClick={useConsoleMode().lock}>锁屏</button>;
    const view = render(<TestPermissionsProvider permissions={[]}>{consoleView()}</TestPermissionsProvider>);
    expect((await hit()).status).toBe("skipped");
    coupledObjectIdsRef.current = new Set();
    view.rerender(consoleView());
    expect((await hit()).status).toBe("skipped");
    coupledObjectIdsRef.current = new Set([1]);
    view.rerender(consoleView(<><ExecArea /><Lock /></>));
    fireEvent.click(screen.getByText("锁屏"));
    expect((await hit()).status).toBe("skipped");
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it.each(["手动", "信号"])("%s 先到，回执前后都不重复消费同一准备", async (first) => {
    render(consoleView());
    await act(async () => {
      const manual = () => capturedTriggers.onTriggerSequence!(1, 15);
      const running = first === "手动" ? manual() : hit();
      manual();
      expect((await hit()).status).toBe("skipped");
      await running;
    });
    expect((await hit()).status).toBe("skipped");
    expect(goSequenceMock).toHaveBeenCalledOnce();
    expect(launchMock).toHaveBeenCalledOnce();
  });

  it.each(["手动", "信号"])("%s 与其他信号同一时刻启动，共用模型只下发一次，独立模型可以并行", async first => {
    const doc = documentRef.current!;
    doc.setup.controlledObjects.push({ ...fixtureObject(), id: 2, name: "O2" });
    doc.motion.actionSequences.push({
      ...doc.motion.actionSequences[1]!, id: 17,
      blocks: [{ id: "other", kind: "pose", objectId: 2, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 } }],
    });
    snapshotsRef.current.push({ descriptor: { id: 2 }, positions: { h: 10, p: 0, y: 0 } });
    coupledObjectIdsRef.current.add(2);
    for (const [index, id, member] of [[2, 16, 1], [3, 17, 2]]) {
      faderSlotsRef.current.push(makeFaderSlot({
        index, sequence: { ...okSequenceItem.sequence, id }, phase: "ready", readySessions: sessions.current, members: [member],
        readyConfirmation: { at: Date.now(), stopGeneration: executionGeneration()! },
        preparedPoses: { [member]: { h: 10, p: 0, y: 0 } },
      }));
    }
    render(consoleView());
    await act(async () => {
      const running = first === "手动" ? capturedTriggers.onTriggerSequence!(1, 15) : hit();
      const conflict = hit({ entryId: "entry-2", sequenceId: 16 });
      const parallel = hit({ entryId: "entry-3", sequenceId: 17 });
      expect((await conflict).status).toBe("skipped");
      expect((await parallel).status).toBe("started");
      await running;
    });
    expect(goSequenceMock.mock.calls.map(([args]) => args.sequenceId)).toEqual([15, 17]);
  });

  it("启动回执失败时不建卡，本次准备失效", async () => {
    goSequenceMock.mockResolvedValueOnce({ ok: false, toast: "error", message: "启动超时" } as never);
    render(consoleView());
    expect(await hit()).toEqual({ status: "failed", reason: "启动超时" });
    expect((await hit()).status).toBe("skipped");
    expect(invalidateSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    expect(goSequenceMock).toHaveBeenCalledOnce();
    expect(launchMock).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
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

  it("上下章按节目顺序切换，到首尾停住；章节下拉与快捷键均不触发设备", () => {
    programState.current.chapters = ["ch-30", "ch-10", "ch-20"].map((id, i) => ({
      id, name: `第 ${i + 1} 章`, items: [],
    }));
    const { rerender } = render(withMode(<ExecArea />));
    const rail = within(screen.getByRole("complementary", { name: "推子章节控制" }));
    const select = rail.getByRole<HTMLSelectElement>("combobox", { name: "选择章节" });
    const prev = rail.getByRole<HTMLButtonElement>("button", { name: "上章" });
    const next = rail.getByRole<HTMLButtonElement>("button", { name: "下章" });
    expect(screen.getAllByRole("group", { name: /^F\d+$/ })).toHaveLength(12);
    expect(prev.disabled).toBe(true);
    fireEvent.click(prev);
    expect(programState.selectedChapterId).toBeNull();
    fireEvent.click(next);
    rerender(withMode(<ExecArea />));
    expect(select.value).toBe("ch-10");
    expect(prev.disabled).toBe(false);
    fireEvent.change(select, { target: { value: "ch-20" } });
    rerender(withMode(<ExecArea />));
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(programState.selectedChapterId).toBe("ch-20");
    fireEvent.click(prev);
    expect(programState.selectedChapterId).toBe("ch-10");
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(cancelPreparedSequenceMock).not.toHaveBeenCalled();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(stopCardMock).not.toHaveBeenCalled();
  });

  it("只读用户看得到当前章，章节下拉与两个切章键均不可操作", () => {
    programState.current.chapters = ["a", "b", "c"].map((id) => ({ id, name: id, items: [] }));
    programState.selectedChapterId = "b";
    render(<TestPermissionsProvider permissions={[]}>{withMode(<ExecArea />)}</TestPermissionsProvider>);
    const rail = within(screen.getByRole("complementary", { name: "推子章节控制" }));
    const select = rail.getByRole<HTMLSelectElement>("combobox", { name: "选择章节" });
    expect(select.value).toBe("b");
    expect(select.disabled).toBe(true);
    expect(rail.getByRole<HTMLButtonElement>("button", { name: "上章" }).disabled).toBe(true);
    expect(rail.getByRole<HTMLButtonElement>("button", { name: "下章" }).disabled).toBe(true);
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
      { safeGroup: false },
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

  it("discards a late preparation acknowledgement after all-stop", async () => {
    let finish!: (result: unknown) => void;
    readySequenceMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(readySequenceMock).toHaveBeenCalledTimes(1);
    beginAllStop()();
    finish({ ok: true, fingerprint: "fp-15", speedPercent: 100 });
    await waitFor(() => expect(setSlotBusyMock).toHaveBeenLastCalledWith(F2_KEY, false));
    expect(markSlotReadyMock).not.toHaveBeenCalled();
  });

  it.each([false, true])("requires a fresh preparation if a member moves while the PLC acknowledgement is pending (returned=%s)", async (returned) => {
    let finish!: (result: unknown) => void;
    readySequenceMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(readySequenceMock.mock.calls[0]?.[0].telemetryByObjectId.get(1).h).toBe(10);
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 25, p: 0, y: 0 } }];
    rerender(withMode(<ExecArea />));
    if (returned) {
      snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 10, p: 0, y: 0 } }];
      rerender(withMode(<ExecArea />));
    }
    finish({ ok: true, fingerprint: "fp-15", speedPercent: 100 });
    await waitFor(() => expect(setSlotBusyMock).toHaveBeenLastCalledWith(F2_KEY, false));
    expect(markSlotReadyMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "重新准备" })).toBeTruthy();
  });

  it("blocks Ready and toasts when a member object is not coupled", () => {
    coupledObjectIdsRef.current = new Set();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(toastWarning).toHaveBeenCalledWith("O1 未耦合，无法准备");
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(markSlotReadyMock).not.toHaveBeenCalled();
  });

  it("有模型没停稳、没耦合时不能准备，按钮仍能按并提示具体模型", async () => {
    const doc = makeDocument();
    doc.setup.controlledObjects.push({ ...fixtureObject(), id: 2, name: "升降台 B" });
    doc.motion.actionSequences[1]!.blocks.push({
      id: "second", kind: "pose", objectId: 2, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 },
    });
    documentRef.current = doc;
    coupledObjectIdsRef.current.add(2);
    const first = snapshotsRef.current[0]!;
    const view = render(withMode(<ExecArea />));
    const prepare = () => screen.getByRole<HTMLButtonElement>("button", { name: "F2 准备" });
    for (const [modelStatus, reason] of [[17, "未静止"], [18, "未静止"], [19, "未静止"], [3, "未静止"],
      [2, "未耦合"], [255, "禁用"], [null, "未耦合"]] as const) {
      snapshotsRef.current = [first, { descriptor: { id: 2 }, positions: { h: 0 }, modelStatus }];
      view.rerender(withMode(<ExecArea />));
      expect(prepare().disabled).toBe(false);
      fireEvent.click(prepare());
      expect(toastWarning).toHaveBeenLastCalledWith(`升降台 B ${reason}，无法准备`);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(readySequenceMock).not.toHaveBeenCalled();
    }
    snapshotsRef.current = [first, { descriptor: { id: 2 }, positions: { h: 10 }, live: true, modelStatus: 16 }];
    view.rerender(withMode(<ExecArea />));
    expect(readySequenceMock).not.toHaveBeenCalled();
    fireEvent.click(prepare());
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalledOnce());
  });

  it("准备回执前即使位置没变，模型曾报告运动也不能点亮 GO", async () => {
    let finish!: () => void;
    readySequenceMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({
        ok: true, name: "正常序列", sequenceHandle: { actionId: 15 }, fingerprint: "fp-15", speedPercent: 100,
      });
    }));
    const view = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    for (const modelStatus of [17, 16]) {
      snapshotsRef.current[0]!.modelStatus = modelStatus;
      view.rerender(withMode(<ExecArea />));
    }
    await act(async () => finish());
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("未静止"));
    expect(markSlotReadyMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("blocks GO and toasts when a member object is not coupled", () => {
    coupledObjectIdsRef.current = new Set();
    faderSlotsRef.current = faderSlotsRef.current.map((slot) =>
      slot.index === 1 ? { ...slot, phase: "ready" } : slot,
    );
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "F2 GO" }));
    expect(toastWarning).toHaveBeenCalledWith("O1 未耦合，不能执行");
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
    expect(markSlotReadyMock.mock.calls[0]?.slice(5, 7)).toEqual([70, 70]);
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

    fireEvent.click(screen.getByRole("button", { name: "准备 · 接入点 2.0 秒" }));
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
    const confirm = screen.getByRole("button", { name: "准备 · 接入点 2.0 秒" }) as HTMLButtonElement;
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
    const confirm = screen.getByRole("button", { name: /^准备 · 接入点/ });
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
    expect((within(screen.getByRole("alertdialog")).getByRole("button", { name: "准备" }) as HTMLButtonElement).disabled).toBe(true);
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
    // 浏览/重备令旧 GO 失效，实际撤销在确认新接入点以后。
    expect(await screen.findByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    expect(invalidateSlotReadyMock).toHaveBeenCalledWith(F2_KEY);
    fireEvent.click(screen.getByRole("button", { name: /^准备 · 接入点/ }));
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

  const queuePair = (status: ExecCard["status"] = "stopped") => {
    const first = makeFaderSlot({ index: 0, entryId: "first", itemKey: "ch-1#first#15", sequence: faderSlotsRef.current[1]!.sequence, queueLength: 2 });
    const second = { ...first, entryId: "second", itemKey: "ch-1#second#16", itemIndex: 1, queuePosition: 1, sequence: { id: 16, name: "回程", durationMs: 2000 } };
    first.nextSequence = second.sequence;
    const sequences = documentRef.current!.motion.actionSequences;
    sequences[sequences.findIndex(seq => seq.id === 16)] = { ...sequences.find(seq => seq.id === 15)!, id: 16, name: "回程" };
    originSlotRef.current = first;
    nextSlotRef.current = second;
    faderSlotsRef.current[0] = first;
    if (status === "completed") execCardsRef.completed.set(first.itemKey, { sequenceId: 15, deviceIds: [1] });
    execCardsRef.current = status === "completed" ? [] : [{
      id: "card-stopped", name: "正常序列", kind: "sequence", source: { kind: "fader", slotIndex: 0, itemKey: first.itemKey },
      durationMs: null, elapsedMs: 700, speedPercent: 80, status, startedAt: 0, emergencyStopped: false,
      sequenceId: 15, sequenceHandle: { actionId: 15 }, trajectoryMode: false,
      run: { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 700, reportedAt: 100 },
    }];
    selectChannelEntryMock.mockImplementation((_chapter: string, _channel: number, entry: string) => {
      faderSlotsRef.current[0] = entry === first.entryId ? first : second;
    });
    return { first, second };
  };

  const nav = (direction: "上一条" | "下一条") => fireEvent.click(screen.getByRole("button", { name: "F1 " + direction }));
  const transitionNext = () => fireEvent.click(screen.getByRole("button", { name: "F1 过渡到下一条" }));

  it("C 通过独立目标指令按区间移动，收到停稳遥测才准备第二条", async () => {
    const { first, second } = queuePair("completed");
    transitionMock.useReal = true;
    const moveTargetModel = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { moveTargetModel, stopModel: vi.fn(async () => ({ success: true })) });
    const live = (h: number) => ({ descriptor: { id: 1, status: "ready" }, positions: { h }, live: true, modelStatus: 16 });
    snapshotsRef.current = [live(10)];
    documentRef.current!.motion.actionSequences[2]!.blocks = [
      { id: "target", kind: "pose", objectId: 1, atMs: 2000, pose: { v1: 410 } },
      { id: "leave", kind: "pose", objectId: 1, atMs: 4000, pose: { v1: 200 } },
    ];
    first.nextTransition = {
      channelIndex: 0, fromEntryId: "first", toEntryId: "second", durationMs: 5000,
      profilesByObject: { 1: {
        v1: { kind: "trapezoid", params: { accelMs: 1000, decelMs: 1000 } },
        v2: { kind: "idle" }, v3: { kind: "idle" },
      } },
    };
    const view = render(withMode(<ExecArea />));
    transitionNext();
    await waitFor(() => expect(moveTargetModel).toHaveBeenCalledWith([
      expect.objectContaining({ deviceId: 1, hTargetPosition: 410, hVelocity: 100, hAcceleration: 100 }),
    ]));
    expect(readySequenceMock).not.toHaveBeenCalled();
    snapshotsRef.current = [live(410)];
    view.rerender(withMode(<ExecArea />));
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalledOnce());
    expect(markSlotReadyMock.mock.calls[0]?.[0]).toBe(second.itemKey);
    expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "second");
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("完成后 C 按相邻条目过渡，到反向起点准备，忽略就近并等手动 GO", async () => {
    const { first, second } = queuePair("completed");
    first.nextTransition = { channelIndex: 0, fromEntryId: "first", toEntryId: "second", durationMs: 800, profilesByObject: {} };
    second.runOptions = { reverse: true, nearest: true, safeGroup: true };
    second.faderValue = 55;
    execCardsRef.completed.get(first.itemKey)!.reverse = true;
    render(withMode(<ExecArea />));
    transitionNext();
    await waitFor(() => expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "second"));
    expect(transitionMock.run).toHaveBeenCalledWith(expect.objectContaining({
      from: first, to: second, previous: expect.objectContaining({ reverse: true }),
    }));
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).toHaveBeenCalledWith(expect.objectContaining({
      sequenceId: 16, faderPercent: 55, safeGroup: 1, runDirection: false,
      startPlan: expect.objectContaining({ nearest: false, direction: -1, targetFrameMs: 2000 }),
    }));
    expect(markSlotReadyMock.mock.calls[0]?.[0]).toBe(second.itemKey);
    expect(closeMock).not.toHaveBeenCalled();
    expect(execCardsRef.completed.has(first.itemKey)).toBe(false);
    expect(goSequenceMock).not.toHaveBeenCalled();
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("偏离终点需先确认，取消后解锁，重复点击不会重复下发", async () => {
    const { first, second } = queuePair("completed");
    const confirmThenMove: ReturnType<typeof useChannelTransition>["run"] =
      async ({ confirmReplan, beforeMove }) => await confirmReplan() && await beforeMove();
    transitionMock.run.mockImplementationOnce(confirmThenMove).mockImplementationOnce(confirmThenMove);
    render(withMode(<ExecArea />));
    transitionNext();
    expect(screen.getByRole("alertdialog").textContent).toContain("按默认速度和加减速度");
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(setSlotBusyMock).toHaveBeenCalledWith(second.itemKey, false));
    expect(setSlotBusyMock).toHaveBeenCalledWith(first.itemKey, false);
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    transitionNext();
    fireEvent.click(screen.getByRole("button", { name: "按当前位置过渡" }));
    fireEvent.click(screen.getByText("force-next"));
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalledOnce());
    expect(transitionMock.run).toHaveBeenCalledTimes(2);
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("过渡失败或未到起点时保留完成记录，重试不下发停止", async () => {
    const { second } = queuePair("completed");
    transitionMock.run.mockImplementationOnce(async ({ beforeMove }) => { await beforeMove(); return false; });
    const view = render(withMode(<ExecArea />));
    transitionNext();
    await waitFor(() => expect(setSlotBusyMock).toHaveBeenCalledWith(second.itemKey, false));
    expect(readySequenceMock).not.toHaveBeenCalled();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 2, p: 0, y: 0 } }];
    view.rerender(withMode(<ExecArea />));
    transitionNext();
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("设备不在下一条起点，未准备"));
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
  });

  it("总停使过渡确认失效，主控未收到解除或准备", async () => {
    const { first } = queuePair("completed");
    transitionMock.run.mockImplementationOnce(async ({ confirmReplan, beforeMove }) => await confirmReplan() && await beforeMove());
    render(withMode(<ExecArea />));
    transitionNext();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await act(async () => beginAllStop()());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(setSlotBusyMock).toHaveBeenCalledWith(first.itemKey, false);
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("D 单独停止通道过渡，锁定本通道操作，不重复停止已完成任务", () => {
    const { first, second } = queuePair("completed");
    transitionMock.active = { itemKey: first.itemKey, toItemKey: second.itemKey, phase: "moving" };
    render(withMode(<ExecArea />));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "F1 过渡到下一条" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "F1 准备" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "F1 停止" }));
    expect(transitionMock.stop).toHaveBeenCalledOnce();
    expect(stopCardMock).not.toHaveBeenCalled();
  });

  it("未耦合、其它通道已准备同一模型或外部任务占用时，不解除旧任务", () => {
    queuePair("completed");
    coupledObjectIdsRef.current.clear();
    const view = render(withMode(<ExecArea />));
    transitionNext();
    expect(toastWarning).toHaveBeenCalledWith("O1 未耦合，无法准备");
    coupledObjectIdsRef.current.add(1);
    faderSlotsRef.current[1]!.phase = "ready";
    view.rerender(withMode(<ExecArea />));
    transitionNext();
    faderSlotsRef.current[1]!.phase = "idle";
    execCardsRef.current.push({
      ...runningCard({}), id: "manual", status: "running", source: { kind: "external" },
      sequenceId: 99, sequenceHandle: { actionId: 99, deviceId: [1] },
    });
    view.rerender(withMode(<ExecArea />));
    transitionNext();
    expect(toastWarning.mock.calls.slice(1)).toEqual(Array(2).fill(["过渡涉及的模型已由其他任务或通道占用"]));
    expect(transitionMock.run).not.toHaveBeenCalled();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
  });

  it("过渡前避让本机手动占用，运动期间为热备登记，在中止后释放", async () => {
    queuePair("completed");
    let settle!: (arrived: boolean) => void;
    transitionMock.run.mockImplementationOnce(async ({ beforeMove, isCurrent }) => {
      if (!await beforeMove() || !isCurrent()) return false;
      return new Promise<boolean>((resolve) => { settle = resolve; });
    });
    render(withMode(<ExecArea />));
    setManualHold("jog", [1]);
    try {
      transitionNext();
      expect(transitionMock.run).not.toHaveBeenCalled();
    } finally {
      setManualHold("jog", null);
    }
    transitionNext();
    await waitFor(() => expect(settle).toBeInstanceOf(Function));
    expect(getManualHoldIds()).toEqual([1]);
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    expect(readySequenceMock).not.toHaveBeenCalled();
    await act(async () => settle(false));
    expect(getManualHoldIds()).toEqual([]);
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
  });

  it("切换章节后迟到的准备回执不能点亮旧条目或关闭原卡", async () => {
    const { first } = queuePair("completed");
    let finish!: () => void;
    readySequenceMock.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, name: "回程", sequenceHandle: { actionId: 16 }, fingerprint: "fp-16", speedPercent: 100 });
    }));
    const view = render(withMode(<ExecArea />));
    transitionNext();
    await waitFor(() => expect(readySequenceMock).toHaveBeenCalledOnce());
    faderSlotsRef.current[0] = { ...first, chapterId: "ch-2", itemKey: "ch-2#first#15" };
    view.rerender(withMode(<ExecArea />));
    await act(async () => finish());
    expect(getManualHoldIds()).toEqual([]);
    expect(markSlotReadyMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("中停后 C 不切条，D 只结束本条任务", () => {
    queuePair();
    render(withMode(<ExecArea />));
    nav("下一条");
    fireEvent.click(screen.getByText("force-next"));
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "F1 结束" }));
    expect(closeMock).toHaveBeenCalledWith("card-stopped");
    expect(stopCardMock).not.toHaveBeenCalled();
    expect(transitionMock.run).not.toHaveBeenCalled();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
  });

  it("F1 正常完成后，F2 能准备同一动作，完成记录不占用序列", async () => {
    queuePair("completed");
    render(withMode(<ExecArea />));
    expect(syncRunningSlotsMock).toHaveBeenLastCalledWith(new Set());
    fireEvent.click(screen.getByRole("button", { name: "F2 准备" }));
    await waitFor(() => expect(readySequenceMock).toHaveBeenCalledWith(expect.objectContaining({ sequenceId: 15 })));
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });
  const prepare = () => fireEvent.click(screen.getByRole("button", { name: "F1 准备" }));
  const renderQueue = (entryId = "first", canRun = true) => {
    realSlotsRef.current = true;
    const sequences: ChapterItem[] = [
      { ...okSequenceItem, channelIndex: 0, entryId: "first", note: "开场" },
      { ...okSequenceItem, channelIndex: 1, entryId: "other", note: "另一通道" },
      { ...emptySequenceItem, channelIndex: 0, entryId: "second" },
      { ...okSequenceItem, channelIndex: 0, entryId: "third", note: "返场", runOptions: { safeGroup: true } },
      { ...okSequenceItem, channelIndex: 0, entryId: "fourth", note: "谢幕" },
    ];
    return <TestPermissionsProvider permissions={canRun ? ["control.run"] : []}>
      {withMode(<ExecutorSlotsProvider
        pageItems={{ chapterId: "ch-1", startIndex: 0, sequences, selectedEntries: { 0: entryId } }}
        sequenceFingerprints={{ 14: "fp-14", 15: "fp-15" }}>
        <ExecArea />
      </ExecutorSlotsProvider>)}
    </TestPermissionsProvider>;
  };
  const queueButton = () => screen.getByRole<HTMLButtonElement>("button", { name: /F1 切换序列/ });
  const openQueue = () => {
    fireEvent.click(queueButton());
    return within(screen.getByRole("dialog", { name: "F1 动作队列" }));
  };

  it("完成后从队列直选相邻条目仍只浏览", () => {
    queuePair("completed");
    render(renderQueue());
    fireEvent.click(openQueue().getByRole("button", { name: /02.*空序列/ }));
    expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "second");
    expect(transitionMock.run).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("同一序列连续引用时锁定两条记录，到位后仅目标条目可手动 GO", async () => {
    queuePair("completed");
    realSlotsRef.current = true;
    const sequences = ["first", "second"].map((entryId) => ({ ...okSequenceItem, entryId, channelIndex: 0 }));
    const page = (entryId: string) => withMode(
      <ExecutorSlotsProvider pageItems={{ chapterId: "ch-1", startIndex: 0, sequences, selectedEntries: { 0: entryId } }}
        sequenceFingerprints={{ 15: "fp-15" }}>
        <ExecArea />
      </ExecutorSlotsProvider>,
    );
    const view = render(page("first"));
    transitionNext();
    await waitFor(() => expect(selectChannelEntryMock).toHaveBeenCalledWith("ch-1", 0, "second"));
    execCardsRef.current = [];
    view.rerender(page("second"));
    expect(queueButton().textContent).toBe("2/2");
    expect(goSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "F1 GO" }));
    await waitFor(() => expect(goSequenceMock).toHaveBeenCalledOnce());
    expect(launchMock).toHaveBeenCalledWith(expect.objectContaining({
      source: { kind: "fader", slotIndex: 0, itemKey: "ch-1#second#15" },
    }));
  });

  it("按节目项直达同通道第三条，保留队列顺序，按目标条目设置准备后才可 GO", async () => {
    const view = render(renderQueue());
    const menu = openQueue();
    expect(menu.getAllByRole("button")).toHaveLength(4);
    expect(menu.queryByText("另一通道")).toBeNull();
    expect(menu.getByRole("button", { current: true }).textContent).toContain("开场");
    fireEvent.click(menu.getByRole("button", { name: /03.*返场/ }));
    expect(selectChannelEntryMock.mock.calls).toEqual([["ch-1", 0, "third"]]);
    expect(screen.queryByRole("dialog", { name: "F1 动作队列" })).toBeNull();
    view.rerender(renderQueue("third"));
    expect(queueButton().textContent).toBe("3/4");
    expect(screen.getByTitle("正常序列 · 返场")).toBeTruthy();
    expect(screen.getByTitle("下一条 · 正常序列 · 谢幕")).toBeTruthy();
    for (const call of [togglePreviewMock, startPreviewMock, releaseSequenceMock, cancelPreparedSequenceMock, readySequenceMock, goSequenceMock]) {
      expect(call).not.toHaveBeenCalled();
    }
    prepare();
    const go = await screen.findByRole("button", { name: "F1 GO" });
    expect(readySequenceMock).toHaveBeenCalledWith(expect.objectContaining({ sequenceId: 15, safeGroup: 1 }));
    expect(goSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(go);
    await waitFor(() => expect(goSequenceMock).toHaveBeenCalledOnce());
  });

  it("选中当前条保留 GO，跳到第三条再返回必须重备，浏览不撤销设备准备", async () => {
    const view = render(renderQueue());
    prepare();
    await screen.findByRole("button", { name: "F1 GO" });
    fireEvent.click(openQueue().getByRole("button", { current: true }));
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "F1 GO" })).toBeTruthy();
    fireEvent.click(openQueue().getByRole("button", { name: /返场/ }));
    view.rerender(renderQueue("third"));
    fireEvent.click(openQueue().getByRole("button", { name: /开场/ }));
    view.rerender(renderQueue("first"));
    expect(screen.getByRole("button", { name: "F1 准备" })).toBeTruthy();
    expect(readySequenceMock).toHaveBeenCalledOnce();
    expect(cancelPreparedSequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("无运行权限、通道运行或尚未停稳时禁止直选", () => {
    const view = render(renderQueue("first", false));
    expect(queueButton().disabled).toBe(true);
    view.rerender(renderQueue());
    openQueue();
    const card: ExecCard = {
      id: "card-1", name: "正常序列", kind: "sequence", sequenceId: 15,
      source: { kind: "fader", slotIndex: 0, itemKey: programItemKey("ch-1", "first", 15) },
      durationMs: null, elapsedMs: 700, speedPercent: 80, status: "running", startedAt: 0, emergencyStopped: false,
    };
    for (const status of ["running", "stopping", "paused"] as const) {
      execCardsRef.current = [{ ...card, status }];
      view.rerender(renderQueue());
      expect(screen.queryByRole("dialog", { name: "F1 动作队列" })).toBeNull();
      expect(queueButton().disabled).toBe(true);
    }
    execCardsRef.current = [{ ...card, status: "stopped" }];
    view.rerender(renderQueue());
    expect(queueButton().disabled).toBe(false);
    expect(screen.queryByRole("dialog", { name: "F1 动作队列" })).toBeNull();
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
  });

  const browseToSecond = () => {
    const view = render(withMode(<ExecArea />));
    fireEvent.click(screen.getByText("pick-next"));
    view.rerender(withMode(<ExecArea />));
    return view;
  };

  it("browses both ways locally and returns to the stopped entry with its original task", () => {
    queuePair();
    const view = browseToSecond();
    expect(screen.getByRole("button", { name: "F1 准备" }).hasAttribute("disabled")).toBe(false);
    nav("上一条");
    view.rerender(withMode(<ExecArea />));
    expect(screen.getByRole("button", { name: "F1 继续" }).hasAttribute("disabled")).toBe(false);
    expect(execCardsRef.current[0]!.run?.runTimeMs).toBe(700);
    for (const call of [releaseSequenceMock, cancelPreparedSequenceMock, readySequenceMock, goSequenceMock, closeMock]) expect(call).not.toHaveBeenCalled();
  });

  it("takes over a stopped task only after the selected entry is successfully prepared and waits for GO", async () => {
    const { second } = queuePair();
    second.faderValue = 60;
    second.runOptions = { nearest: false, reverse: false, safeGroup: true };
    browseToSecond();
    prepare();
    await waitFor(() => expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false }));
    expect(releaseSequenceMock).toHaveBeenCalledWith({ actionId: 15, trajectoryMode: false, deviceId: [] });
    expect(readySequenceMock).toHaveBeenCalledWith(expect.objectContaining({ sequenceId: 16, faderPercent: 60, safeGroup: 1 }));
    expect(releaseSequenceMock.mock.invocationCallOrder[0]).toBeLessThan(readySequenceMock.mock.invocationCallOrder[0]!);
    expect(markSlotReadyMock.mock.invocationCallOrder[0]).toBeLessThan(closeMock.mock.invocationCallOrder[0]!);
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("allows a repeated reference to take ownership independently", async () => {
    const { first, second } = queuePair();
    second.sequence = { ...first.sequence! };
    second.itemKey = "ch-1#second#15";
    browseToSecond();
    prepare();
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalled());
    expect(markSlotReadyMock.mock.calls[0]?.slice(0, 2)).toEqual([second.itemKey, 15]);
    expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false });
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("keeps the stopped task on release failure and on prepare failure, and retries without releasing twice", async () => {
    queuePair();
    releaseSequenceMock.mockResolvedValueOnce({ ok: false, toast: "warning", message: "释放失败" });
    browseToSecond();
    prepare();
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("释放失败"));
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    readySequenceMock.mockResolvedValueOnce({ ok: false, toast: "warning", message: "准备失败" });
    prepare();
    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith("准备失败"));
    expect(closeMock).not.toHaveBeenCalled();
    prepare();
    await waitFor(() => expect(closeMock).toHaveBeenCalledWith("card-stopped", { release: false }));
    expect(releaseSequenceMock).toHaveBeenCalledTimes(2);
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("接入点确认前模型开始运动，保留旧任务且不下发准备", async () => {
    queuePair();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    const view = browseToSecond();
    prepare();
    await screen.findByRole("heading", { name: "选择从哪里开始" });
    snapshotsRef.current[0]!.modelStatus = 17;
    view.rerender(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: /^准备 · 接入点/ }));
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("未静止"));
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("does not release the stopped action before the operator confirms a changed start position", async () => {
    queuePair();
    snapshotsRef.current = [{ descriptor: { id: 1 }, positions: { h: 0, p: 0, y: 0 } }];
    browseToSecond();
    prepare();
    expect(await screen.findByRole("heading", { name: "选择从哪里开始" })).toBeTruthy();
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("leaving a ready item disarms GO locally and defers PLC cancellation until explicit preparation", async () => {
    const { first, second } = queuePair();
    execCardsRef.current = [];
    first.phase = "ready";
    heldSlotRef.current = first;
    const view = browseToSecond();
    expect(invalidateSlotReadyMock).toHaveBeenCalledWith(first.itemKey);
    expect(cancelPreparedSequenceMock).not.toHaveBeenCalled();
    first.phase = "idle";
    nav("上一条");
    view.rerender(withMode(<ExecArea />));
    expect(screen.getByRole("button", { name: "F1 准备" }).hasAttribute("disabled")).toBe(false);
    expect(cancelPreparedSequenceMock).not.toHaveBeenCalled();
    nav("下一条");
    view.rerender(withMode(<ExecArea />));
    cancelPreparedSequenceMock.mockResolvedValueOnce({ ok: false, toast: "error", message: "撤销失败" });
    prepare();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("撤销失败"));
    expect(readySequenceMock).not.toHaveBeenCalled();
    prepare();
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalled());
    expect(clearSlotReadyMock).toHaveBeenCalledWith(first.itemKey);
    expect(markSlotReadyMock.mock.calls[0]?.[0]).toBe(second.itemKey);
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it.each(["running", "stopping", "paused"] as const)("refuses forced navigation during %s", status => {
    queuePair(status);
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByText("force-next"));
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("can cancel the hardware preparation on returning to a browsed-away entry", async () => {
    const { first } = queuePair();
    execCardsRef.current = [];
    first.hasHeldPreparation = true;
    heldSlotRef.current = first;
    render(withMode(<ExecArea />));
    expect(screen.getByRole("button", { name: "F1 准备" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "F1 通道选项" }));
    fireEvent.click(screen.getByRole("button", { name: "取消准备" }));
    await waitFor(() => expect(clearSlotReadyMock).toHaveBeenCalledWith(first.itemKey));
    expect(cancelPreparedSequenceMock).toHaveBeenCalledWith({ actionId: 15, trajectoryMode: false, deviceId: [1] });
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("does not prepare the old entry after changing chapters during an outstanding release", async () => {
    queuePair();
    let finishRelease!: (value: { ok: true }) => void;
    releaseSequenceMock.mockImplementationOnce(() => new Promise(resolve => { finishRelease = resolve; }));
    const view = browseToSecond();
    prepare();
    expect(releaseSequenceMock).toHaveBeenCalledTimes(1);
    faderSlotsRef.current[0] = { ...faderSlotsRef.current[0]!, chapterId: "ch-2", itemKey: "ch-2#first#16" };
    view.rerender(withMode(<ExecArea />));
    await act(async () => finishRelease({ ok: true }));
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });

  it("does not replace an action owned by a different task", () => {
    queuePair();
    execCardsRef.current.push({ ...execCardsRef.current[0]!, id: "external", source: { kind: "program" }, sequenceId: 16, sequenceHandle: { actionId: 16 } });
    browseToSecond();
    prepare();
    expect(toastWarning).toHaveBeenCalledWith("该动作已由其他任务占用");
    expect(releaseSequenceMock).not.toHaveBeenCalled();
    expect(readySequenceMock).not.toHaveBeenCalled();
  });

  it("refuses explicit prepare and browse without control permission", () => {
    queuePair();
    render(<TestPermissionsProvider permissions={[]}>{withMode(<ExecArea />)}</TestPermissionsProvider>);
    fireEvent.click(screen.getByText("force-next"));
    capturedTriggers.onTriggerSequence?.(0, 15);
    expect(selectChannelEntryMock).not.toHaveBeenCalled();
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
    fireEvent.click(screen.getByRole("button", { name: "准备 · 接入点 1.0 秒" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ targetFrameMs: 1000, nearest: true });
  });

  it.each([
    { nearest: true, choice: /^从头开始/ },
    { nearest: true, choice: /^指定位置/ },
    { nearest: false, choice: /^指定位置/ },
    { nearest: false, choice: /^就近接入/ },
  ])("弹窗改选 $choice 时沿用打开前的就近开关 $nearest 计算过渡", async ({ nearest, choice }) => {
    forced();
    documentRef.current!.motion.actionSequences[1]!.transitionDefaultsByObject = { 1: { speed: 4, acceleration: 8 } };
    faderSlotsRef.current[1]!.runOptions.nearest = nearest;
    at(0);
    await openDialog();
    fireEvent.click(screen.getByRole("radio", { name: choice }));
    fireEvent.click(screen.getByRole("button", { name: /^准备 · 接入点/ }));
    await waitFor(() => expect(markSlotReadyMock).toHaveBeenCalledOnce());
    const move = preparedPlan().members[0].axes[0];
    if (nearest) expect(move).toMatchObject({ velocity: 4, acceleration: 8, deceleration: 8 });
    else expect(move.velocity).toBeGreaterThan(4);
    expect(goSequenceMock).not.toHaveBeenCalled();
  });

  it("starts from the beginning instead of the nearest frame when the operator picks it", async () => {
    at(50);
    await openDialog();
    fireEvent.click(screen.getByRole("radio", { name: /^从头开始/ }));
    expect(screen.getByTestId("entry-run-time").textContent).toBe("2.0 秒");
    expect(screen.getByText("完整动作")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "准备 · 接入点 0.0 秒" }));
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
    fireEvent.click(screen.getByRole("button", { name: "准备 · 接入点 1.2 秒" }));
    await waitFor(() => {
      expect(markSlotReadyMock).toHaveBeenCalledTimes(1);
    });
    expect(preparedPlan()).toMatchObject({ forced: true, targetFrameMs: 1200, nearest: true, startMode: "nearest" });
  });

  it("starts a non-forced action exactly at the specified time", async () => {
    at(50);
    await openDialog();
    // 成员正停在 1000ms 的折返点：非强制就近也从这里原地接入
    expect(screen.getByRole("button", { name: "准备 · 接入点 1.0 秒" })).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: "准备 · 接入点 1.1 秒" }));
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
    fireEvent.click(screen.getByRole("button", { name: /^准备 · 接入点/ }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.getByText("设备位置在弹窗打开后变了，已按现在的位置重新计算，请再确认一次。")).toBeTruthy();
    expect(readySequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^准备 · 接入点/ }));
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
        run: { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 1500, reportedAt: 0 },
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
    // 曲线从 2000ms 开始，runTime 1500 早于它
    documentRef.current!.motion.actionSequences[1]!.blocks = [
      { id: "ok-pose", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 2000, pose: { v1: 10, v2: 0, v3: 0 } },
      { id: "end", kind: "pose", objectId: FIXTURE_OBJECT_ID, atMs: 3000, pose: { v1: 50, v2: 0, v3: 0 } },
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
    armCard({ run: { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 500, reportedAt: 0 } });
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, direction: 1, targetFrameMs: 0 });
  });

  it("非强制继续跳过已结束的末帧，确认回到当前段起点后再启动", async () => {
    armCard();
    render(withMode(<ExecArea />));
    fireEvent.click(screen.getByRole("button", { name: "force-continue" }));
    // 2000ms 是正向终点，10 → 50 需要先移动到 1000ms 的折返点。
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(readySequenceMock).not.toHaveBeenCalled();
    expect(goSequenceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始运行，从 1.0 秒开始" }));
    await waitFor(() => {
      expect(goSequenceMock).toHaveBeenCalledTimes(1);
    });
    expect(readyArgs().startPlan).toMatchObject({ nearest: true, direction: 1, targetFrameMs: 1000 });
  });

  it("reverse-backs a card that ended normally", async () => {
    forced();
    armCard({ status: "completed", run: { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 2000, reportedAt: 0 } });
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
    documentRef.current!.motion.actionSequences[1]!.transitionDefaultsByObject = { 1: { speed: 4, acceleration: 8 } };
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
    expect(readyArgs().startPlan).toMatchObject({
      nearest: true, targetFrameMs: 2000, startMode: "nearest",
      members: [{ axes: [{ velocity: 4, acceleration: 8, deceleration: 8 }] }],
    });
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
    sequences: [15, 16, 15, 16].map((id, channelIndex) => ({
      kind: "sequence" as const, channelIndex, entryId: "item-" + channelIndex,
      sequence: { id, name: id === 15 ? "正常序列" : "指令序列", durationMs: 2000 },
    })),
  });

  const faderCard = (chapterId: string, slotIndex: number, sequenceId: number): ExecCard => ({
    id: `card-${chapterId}-${slotIndex}`,
    kind: "sequence",
    name: String(sequenceId),
    source: { kind: "fader", slotIndex, itemKey: programItemKey(chapterId, "item-" + slotIndex, sequenceId) },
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
      const stop = within(screen.getByRole("group", { name: label })).queryByRole("button", { name: label + " 停止" });
      return stop !== null && !stop.hasAttribute("disabled");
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
              { id: "14", name: "空序列", type: "sequence", entryId: "entry-0", channelIndex: 0 },
              { id: "15", name: "正常序列", type: "sequence", entryId: "entry-1", channelIndex: 1 },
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
