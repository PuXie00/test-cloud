// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { ConsoleModeProvider, useConsoleMode } from "../../hooks/use-console-mode";
import type { Program } from "./program-data";
import { ProgramPanel } from "./program-panel";
import { ProgramSequenceRow } from "./program-sequence-row";

const okSequence: ActionSequenceConfig = {
  id: 15,
  name: "正常序列",
  trajectoryMode: false,
  blocks: [
    {
      id: "pose-1",
      kind: "pose",
      objectId: 1,
      atMs: 1000,
      pose: { v1: 0, v2: 0, v3: 0 },
    },
  ],
  segments: [],
};

const inUseKeys = vi.hoisted(() => new Set<string>());
const editSequence = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/use-edit-sequence", () => ({ useEditSequence: () => editSequence }));
vi.mock("../../hooks/use-executor-slots", () => ({
  programItemKey: (chapterId: string, entryId: string) => `${chapterId}/${entryId}`,
  useExecutorSlots: () => ({ slotForProgramItem: (key: string) => ({ phase: inUseKeys.has(key) ? "running" : "idle", isBusy: false }) }),
}));

const { programState, programActions, actionBuilderState, documentRef } = vi.hoisted(() => ({
  programActions: {
    setProgramItemNote: vi.fn(() => true),
    setCurrentChapter: vi.fn(),
    renameChapter: vi.fn(() => true),
    moveItemInChannel: vi.fn(() => true),
    moveItemToChannel: vi.fn(),
    removeItem: vi.fn(() => true),
    nextPage: vi.fn(),
    prevPage: vi.fn(),
  },
  programState: {
    current: {
      id: "program-a",
      name: "节目 A",
      chapters: [] as Program["chapters"],
    } as Program,
  },
  actionBuilderState: {
    current: {
      sequences: [] as ActionSequenceConfig[],
      programs: [] as Array<{
        id: string;
        name: string;
        type: "program";
        note?: string;
        children: Array<{
          id: string;
          name: string;
          type: "chapter";
          channelNotes?: string[];
          channelTransitions?: ChannelTransitionConfig[];
          children: Array<{ channelIndex: number; entryId: string; id: string; name: string; type: "sequence"; note?: string }>;
        }>;
      }>,
      handleProgramItemNoteChange: vi.fn(() => true),
      handleChannelNoteChange: vi.fn(() => true),
      handleEditChannelTransitions: vi.fn(),
      handleChapterAdd: vi.fn(),
      handleChapterRename: vi.fn(() => true),
      handleProgramItemInsert: vi.fn(),
      handleProgramItemRemove: vi.fn(),
      handleProgramItemMove: vi.fn(),
    },
  },
  documentRef: {
    current: null as ReturnType<typeof createEmptyDocument> | null,
  },
}));

vi.mock("../../hooks/use-program", () => ({
  useProgram: () => ({
    program: programState.current,
    setProgramItemNote: programActions.setProgramItemNote,
    currentChapterId: programState.current.chapters[0]?.id ?? "ch-1",
    currentPageIndex: 0,
    setCurrentChapter: programActions.setCurrentChapter,
    renameChapter: programActions.renameChapter,
    moveItemInChannel: programActions.moveItemInChannel,
    moveItemToChannel: programActions.moveItemToChannel,
    removeItem: programActions.removeItem,
    nextPage: programActions.nextPage,
    prevPage: programActions.prevPage,
    addChapter: vi.fn(),
    addSequence: vi.fn(),
    isProgramEmpty: programState.current.chapters.length === 0,
  }),
}));

vi.mock("../action-builder/use-action-builder", () => ({
  useActionBuilder: () => actionBuilderState.current,
}));

vi.mock("../../hooks/use-exec-cards", () => ({
  useExecCards: () => ({ launch: vi.fn() }),
}));

vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: documentRef.current
      ? { id: documentRef.current.meta.id, document: documentRef.current }
      : null,
    getCurrentDocument: () => documentRef.current,
  }),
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

/** 控制页的各项操作收在「更多操作」菜单里 */
const openMenu = (location: string) =>
  fireEvent.keyDown(screen.getByRole("button", { name: `更多操作 ${location}` }), { key: "Enter" });
const openNote = (location: string, variant = "control") => {
  if (variant === "authoring") {
    fireEvent.click(screen.getByRole("button", { name: `编辑动作备注 ${location}` }));
    return;
  }
  openMenu(location);
  fireEvent.click(screen.getByRole("menuitem", { name: "备注…" }));
};

const makeChapterItems = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    kind: "sequence" as const,
    entryId: "row-" + index, channelIndex: index % 12,
    sequence: { id: index + 1, name: `S${index + 1}`, durationMs: 1000 },
  }));

const setNoteProject = (programId: string, chapterId: string, sequenceIds: number[]) => {
  const document = createEmptyDocument({ id: "project-a", name: "晚会", author: "测试" });
  document.motion = {
    actionSequences: [...new Set(sequenceIds)].map((id) => ({ ...okSequence, id })),
    programs: [{ id: programId, name: "晚会", chapters: [{
      id: chapterId, name: "开场",
      items: sequenceIds.map((refId, index) => ({ kind: "sequence", refId, entryId: "row-" + index, channelIndex: index % 12 })),
    }] }],
  };
  documentRef.current = document;
  return document.motion.programs[0]!.chapters[0]!;
};

afterEach(() => {
  cleanup();
  inUseKeys.clear();
  for (const action of [editSequence, programActions.moveItemInChannel, programActions.moveItemToChannel,
    programActions.removeItem]) action.mockClear();
  programActions.setProgramItemNote.mockClear();
  actionBuilderState.current.handleProgramItemNoteChange.mockClear();
  actionBuilderState.current.handleEditChannelTransitions.mockClear();
  programActions.setCurrentChapter.mockClear();
  programActions.renameChapter.mockClear();
  actionBuilderState.current.handleChapterRename.mockClear();
  programActions.nextPage.mockClear();
  programActions.prevPage.mockClear();
  togglePreviewMock.mockClear();
  startPreviewMock.mockClear();
  stopPreviewMock.mockClear();
  previewSequenceIdRef.current = null;
  programState.current = { id: "program-a", name: "节目 A", chapters: [] };
  actionBuilderState.current.programs = [];
  actionBuilderState.current.sequences = [];
  Reflect.deleteProperty(actionBuilderState.current, "channelTransitionDraft");
  documentRef.current = null;
});

const motionSequence = (id: number, name: string, start: number, end: number): ActionSequenceConfig => ({
  id, name, trajectoryMode: true, segments: [],
  blocks: [
    { kind: "pose", id: "a", atMs: 0, objectId: 1, pose: { v1: start } },
    { kind: "pose", id: "b", atMs: 10000, objectId: 1, pose: { v1: end } },
  ],
});

/** 「升起」到「下降」有 5 s 的自定义过渡，「下降」结束处就是「复位」的起点。 */
const transitionProject = (profile: "trapezoid" | "idle" = "trapezoid") => {
  const document = createEmptyDocument({ id: "project-a", name: "晚会", author: "测试" });
  document.setup.controlledObjects = [singlePointFixture()];
  const sequences = [motionSequence(1, "升起", 300, 100), motionSequence(2, "下降", 500, 900), motionSequence(3, "复位", 900, 300)];
  const custom: ChannelTransitionConfig = {
    channelIndex: 0, fromEntryId: "row-0", toEntryId: "row-1", durationMs: 5000,
    profilesByObject: { 1: {
      v1: profile === "idle" ? { kind: "idle" } : { kind: "trapezoid", params: { accelMs: 1000, decelMs: 1000 } },
      v2: { kind: "idle" }, v3: { kind: "idle" },
    } },
  };
  document.motion = {
    actionSequences: sequences,
    programs: [{ id: "p", name: "晚会", chapters: [{
      id: "c", name: "开场", channelTransitions: [custom],
      items: sequences.map((item, index) => ({ kind: "sequence", refId: item.id, entryId: `row-${index}`, channelIndex: 0 })),
    }] }],
  };
  documentRef.current = document;
  actionBuilderState.current.sequences = sequences;
  actionBuilderState.current.programs = [{ id: "p", name: "晚会", type: "program", children: [{
    id: "c", name: "开场", type: "chapter", channelTransitions: [custom],
    children: sequences.map((item, index) => ({
      type: "sequence", id: String(item.id), name: item.name, channelIndex: 0, entryId: `row-${index}`,
    })),
  }] }];
  programState.current.chapters = [{
    id: "c", name: "开场", channelTransitions: [custom],
    items: sequences.map((item, index) => ({
      kind: "sequence", entryId: `row-${index}`, channelIndex: 0, sequence: { id: item.id, name: item.name, durationMs: 10000 },
    })),
  }];
};

describe("通道内过渡", () => {
  const renderAuthoring = () => render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);

  it("相邻条目之间显示过渡时长和状态，点击过渡行定位到这一段", () => {
    transitionProject();
    renderAuthoring();
    const custom = screen.getByRole("button", { name: /^编辑第 1→2 条过渡：升起 → 下降 · 5\.0 s · 自定义$/ });
    expect(custom.textContent).toBe("5.0 s自定义");
    // 颜色和字号同时生效（tailwind-merge 会把自定义字号当成颜色类合并掉）
    expect(within(custom).getByText("自定义").parentElement!.className).toMatch(/text-body-sm.*text-primary/);
    const still = screen.getByRole("button", { name: /^编辑第 2→3 条过渡：下降 → 复位 · 首尾同位，不运动$/ });
    expect(still.textContent).toBe("—同位");
    fireEvent.click(still);
    expect(actionBuilderState.current.handleEditChannelTransitions).toHaveBeenCalledWith("p", "c", 0, 1);
  });

  it("编辑过渡时锁定本通道的条目，列表按编辑中的区间显示并高亮这一段", () => {
    transitionProject();
    Object.assign(actionBuilderState.current, { channelTransitionDraft: {
      programId: "p", chapterId: "c", channelIndex: 0, index: 1, chapterName: "开场", entries: [], saved: [],
      intervals: [{ config: undefined }, { config: undefined }],
    } });
    renderAuthoring();
    expect(screen.getByText("编辑过渡中")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "移除 升起" })).toBeNull();
    expect(screen.queryByRole("button", { name: "上移 下降" })).toBeNull();
    expect(screen.queryByText("拖入 F1 队尾")).toBeNull();
    expect(screen.getByRole("button", { name: /^编辑第 2→3 条过渡/, pressed: true })).toBeTruthy();
    const number = within(screen.getByLabelText(/^下降/)).getByText("2");
    expect(number.className).toMatch(/text-mono-sm.*text-primary/);
    expect(screen.getByRole("button", { name: /^编辑第 1→2 条过渡：升起 → 下降 · 10\.0 s · 默认$/ })).toBeTruthy();
  });

  it("自定义过渡失效时节目标出待修复，通道按钮打开第一段待修复的过渡", () => {
    transitionProject("idle");
    renderAuthoring();
    expect(screen.getByLabelText("开场 · F1 第 1→2 条过渡：「单点」的过渡端点已变化，请重设区间")).toBeTruthy();
    const row = screen.getByRole("button", { name: /^编辑第 1→2 条过渡：.*过渡端点已变化/ });
    expect(row.textContent).toBe("5.0 s待修复");
    const edit = screen.getByRole("button", { name: "编辑通道内过渡 开场 · F1" });
    expect(edit.title).toBe("编辑通道内过渡（1 个待修复）");
    fireEvent.click(edit);
    expect(actionBuilderState.current.handleEditChannelTransitions).toHaveBeenCalledWith("p", "c", 0, 0);
  });

  it("单帧前面没有过渡：入口跳过这一段，后面全是单帧时不能打开", () => {
    transitionProject();
    const toSingle = (id: number) => {
      const document = documentRef.current as ReturnType<typeof createEmptyDocument>;
      const actionSequences = document.motion.actionSequences.map((item) => (item.id === id ? { ...item, blocks: [item.blocks[1]!] } : item));
      documentRef.current = { ...document, motion: { ...document.motion, actionSequences } };
      actionBuilderState.current.sequences = actionSequences;
    };
    toSingle(2);
    renderAuthoring();
    expect(screen.getByText("第 1→2 条过渡：升起 → 下降 · 无需过渡")).toBeTruthy();
    const edit = () => screen.getByRole("button", { name: "编辑通道内过渡 开场 · F1" }) as HTMLButtonElement;
    fireEvent.click(edit());
    expect(actionBuilderState.current.handleEditChannelTransitions).toHaveBeenLastCalledWith("p", "c", 0, 1);
    cleanup();
    toSingle(3);
    renderAuthoring();
    expect([edit().disabled, edit().title]).toEqual([true, "后面都是单帧，没有过渡"]);
  });

  it("移除条目前说明会丢弃的自定义过渡", () => {
    transitionProject();
    renderAuthoring();
    fireEvent.click(screen.getByRole("button", { name: "移除 下降" }));
    expect(screen.getByText("将同时丢弃 1 个自定义过渡")).toBeTruthy();
  });

  it("控制页只读显示相邻条目之间的过渡", () => {
    transitionProject();
    render(<ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>);
    expect(screen.getByText("第 1→2 条过渡：升起 → 下降 · 5.0 s · 自定义")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /条过渡/ })).toBeNull();
  });
});

describe("条目上的标识", () => {
  const options = { safeGroup: true, nearest: true, reverse: true, forced: true };
  const show = (singleFrame: boolean) => render(
    <ProgramSequenceRow name="景片就位" sequenceId={1} chapterName="开场" itemIndex={0} durationLabel="160.0 s" singleFrame={singleFrame} {...options} />,
  );

  it("单帧写在名称下面，只留起作用的强制和安全组，时间是末次出发", () => {
    show(true);
    const row = screen.getByLabelText("景片就位，单帧，强制轨迹，安全组");
    expect(within(row).getByText("单帧")).toBeTruthy();
    expect(within(row).getByText("160.0 s").title).toBe("末次出发");
    cleanup();
    show(false);
    const multi = screen.getByLabelText("景片就位，强制轨迹，安全组，就近，反向");
    expect(within(multi).queryByText("单帧")).toBeNull();
    expect(within(multi).getByText("160.0 s").title).toBe("");
  });
});

describe("ProgramPanel variants", () => {
  it("序列可拖到指定行前，同一引用拖到另一 F 编号保留其身份", () => {
    actionBuilderState.current.sequences = [okSequence];
    actionBuilderState.current.programs = [{ id: "p", name: "节目", type: "program", children: [{
      id: "c", name: "开场", type: "chapter", children: [{ id: "15", name: "正常序列", type: "sequence", entryId: "row-0", channelIndex: 0 }],
    }] }];
    render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);
    const payload = new Map([["application/x-library-item", JSON.stringify({ kind: "sequence", id: 15 })]]);
    const dataTransfer = {
      get types() { return [...payload.keys()]; },
      getData: (key: string) => payload.get(key) ?? "",
      setData: (key: string, value: string) => payload.set(key, value),
    };
    fireEvent.drop(screen.getByLabelText("正常序列，单帧"), { dataTransfer });
    expect(actionBuilderState.current.handleProgramItemInsert)
      .toHaveBeenCalledWith("c", { kind: "sequence", refId: 15, channelIndex: 0 }, 0, "p");
    payload.clear();
    const row = screen.getByLabelText("正常序列，单帧");
    const remove = screen.getByRole("button", { name: "移除 正常序列" });
    fireEvent.pointerDown(remove, { button: 0 });
    expect(fireEvent.dragStart(row, { dataTransfer })).toBe(false);
    expect(payload.size).toBe(0);
    const name = within(row).getByText("正常序列");
    fireEvent.pointerDown(name, { button: 0 });
    fireEvent.dragStart(row, { dataTransfer });
    fireEvent.drop(screen.getByRole("button", { name: "F12" }), { dataTransfer });
    expect(actionBuilderState.current.handleProgramItemMove).toHaveBeenCalledWith("c", 0, 1, 11, "p", "row-0");
    expect(screen.getByRole("button", { name: "F12", pressed: true })).toBeTruthy();
  });

  it("编排页给同一序列的第二个条目单独填写多行备注", () => {
    setNoteProject("b", "chapter", [15, 15]).items[0]!.note = "先升幕";
    const item = { id: "15", type: "sequence" as const, name: okSequence.name, channelIndex: 0 };
    actionBuilderState.current.sequences = [okSequence];
    actionBuilderState.current.programs = [
      { id: "a", type: "program", name: "上半场", children: [] },
      { id: "b", type: "program", name: "下半场", children: [
        { id: "chapter", type: "chapter", name: "谢幕", children: [{ ...item, entryId: "row-0", note: "先升幕" }, { ...item, entryId: "row-1" }] },
      ] },
    ];
    render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);
    expect(screen.getByText("先升幕")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑动作备注 正常序列（谢幕 · F1 · 第 2 项）" }));
    expect(screen.getByRole("dialog", { name: /谢幕.*第 2 项.*正常序列/ })).toBeTruthy();
    const field = screen.getByRole("textbox", { name: "动作备注" }) as HTMLTextAreaElement;
    expect(field.value).toBe("");
    fireEvent.change(field, { target: { value: "候场\n等音乐" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
    expect(actionBuilderState.current.handleProgramItemNoteChange)
      .toHaveBeenCalledWith("b", "chapter", 1, 15, "候场\n等音乐", "row-1");
    expect(togglePreviewMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("控制页 F1 的第二条动作可取消编辑或清空备注，备注按钮和弹窗均不触发动作预览", () => {
    const items = makeChapterItems(12);
    const chapter = setNoteProject("program-a", "ch-1", [...items.map((item) => item.sequence.id), 1]);
    chapter.items[12]!.note = "开场倒计时";
    programState.current.chapters = [{
      id: "ch-1", name: "开场", items: [...items, { ...items[0]!, entryId: "row-12", note: "开场倒计时" }],
    }];
    render(<ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>);
    const edit = screen.getByRole("button", { name: "更多操作 S1（开场 · F1 · 第 2 项）" });
    vi.useFakeTimers();
    fireEvent.pointerDown(edit, { button: 0, clientX: 4, clientY: 4 });
    vi.advanceTimersByTime(450);
    fireEvent.pointerUp(edit);
    vi.useRealTimers();
    // 按下即打开菜单，先收起
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(startPreviewMock).not.toHaveBeenCalled();
    openNote("S1（开场 · F1 · 第 2 项）");
    expect(screen.getByRole("dialog", { name: /开场.*第 2 项.*S1/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "彩排" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(programActions.setProgramItemNote).not.toHaveBeenCalled();
    openNote("S1（开场 · F1 · 第 2 项）");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("开场倒计时");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
    expect(programActions.setProgramItemNote).toHaveBeenCalledWith("program-a", "ch-1", 12, 1, "", "row-12");
    expect(togglePreviewMock).not.toHaveBeenCalled();
  });

  it.each(["authoring", "control"] as const)("阻止 %s 页把备注草稿保存到换序后的同名动作", (variant) => {
    const persistedChapter = setNoteProject(variant === "control" ? "program-a" : "p", "c", [1, 1]);
    const item = { ...makeChapterItems(1)[0]!, channelIndex: 0 };
    const controlItems = [item, { ...item, entryId: "row-1" }];
    const node = { id: "1", name: "S1", type: "sequence" as const, channelIndex: 0, entryId: "row-0" };
    const authoringItems = [node, { ...node, entryId: "row-1" }];
    const controlChapter = { id: "c", name: "开场", items: controlItems };
    const authoringChapter = { id: "c", name: "开场", type: "chapter" as const, children: authoringItems };
    programState.current.chapters = [controlChapter];
    actionBuilderState.current.programs = [{ id: "p", name: "晚会", type: "program", children: [authoringChapter] }];
    const panel = () => <ConsoleModeProvider><ProgramPanel variant={variant} /></ConsoleModeProvider>;
    const { rerender } = render(panel());
    openNote("S1（开场 · F1 · 第 2 项）", variant);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "第二次出场" } });

    persistedChapter.items = persistedChapter.items.slice().reverse();
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
    expect(programActions.setProgramItemNote).not.toHaveBeenCalled();
    expect(actionBuilderState.current.handleProgramItemNoteChange).not.toHaveBeenCalled();

    controlChapter.items = controlItems.slice().reverse();
    authoringChapter.children = authoringItems.slice().reverse();
    rerender(panel());
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));

    expect(programActions.setProgramItemNote).not.toHaveBeenCalled();
    expect(actionBuilderState.current.handleProgramItemNoteChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/条目已变更/);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("第二次出场");
  });

  it("控制页重建动作列表后仍可给工程中的同一条目保存备注", () => {
    const item = makeChapterItems(1)[0]!;
    setNoteProject("program-a", "c", [1]);
    programState.current.chapters = [{ id: "c", name: "开场", items: [item] }];
    const panel = () => <ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>;
    const { rerender } = render(panel());
    openNote("S1（开场 · F1 · 第 1 项）");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "等灯光" } });

    programState.current.chapters = [{ id: "c", name: "开场", items: [{ ...item }] }];
    rerender(panel());
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));

    expect(programActions.setProgramItemNote).toHaveBeenCalledWith("program-a", "c", 0, 1, "等灯光", "row-0");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["authoring", "control"] as const)("同一个序列的两个无备注引用被对调，%s 的旧行不得误写", (variant) => {
    const chapter = setNoteProject("program-a", "c", [1, 1]);
    chapter.items = [{ ...chapter.items[0]!, entryId: "b" }, { ...chapter.items[1]!, entryId: "a" }];
    const ids = ["a", "b"];
    programState.current.chapters = [{ id: "c", name: "开场",
      items: ids.map((entryId) => ({ ...makeChapterItems(1)[0]!, entryId, channelIndex: 0 })) }];
    actionBuilderState.current.programs = [{ id: "program-a", name: "晚会", type: "program", children: [{
      id: "c", name: "开场", type: "chapter", children: ids.map((entryId) => ({
        entryId, channelIndex: 0, id: "1", name: "S1", type: "sequence",
      })),
    }] }];
    render(<ConsoleModeProvider><ProgramPanel variant={variant} /></ConsoleModeProvider>);
    openNote("S1（开场 · F1 · 第 1 项）", variant);
    expect(screen.getByRole("alert").textContent).toMatch(/条目已变更/);
    expect((screen.getByRole("button", { name: "保存备注" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("工程已更新但动作行尚未刷新时，旧动作行不能打开另一条目的备注", () => {
    const chapter = setNoteProject("program-a", "c", [1, 1]);
    chapter.items[0]!.note = "第二次出场";
    const item = makeChapterItems(1)[0]!;
    programState.current.chapters = [{
      id: "c", name: "开场", items: [{ ...item, note: "第一次出场" }, { ...item, entryId: "row-1" }],
    }];
    render(<ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>);
    openNote("S1（开场 · F1 · 第 1 项）");

    expect(screen.getByRole("alert").textContent).toMatch(/条目已变更/);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("第一次出场");
    expect((screen.getByRole("button", { name: "保存备注" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each(["authoring", "control"] as const)("shows %s notes read-only without program.edit", (variant) => {
    programState.current = { id: "p", name: "晚会", note: "原节目说明", chapters: [{
      id: "c", name: "第一章", items: [{ ...makeChapterItems(1)[0]!, note: "等待追光" }],
    }] };
    actionBuilderState.current.programs = [{ id: "p", name: "晚会", type: "program", note: "原节目说明", children: [{
      id: "c", name: "第一章", type: "chapter",
      children: [{ id: "1", name: "S1", type: "sequence", channelIndex: 0, entryId: "row-0", note: "等待追光" }],
    }] }];
    render(
      <TestPermissionsProvider permissions={[]}>
        <ConsoleModeProvider><ProgramPanel variant={variant} /></ConsoleModeProvider>
      </TestPermissionsProvider>,
    );
    expect(screen.getByText("等待追光")).toBeTruthy();
    expect(screen.getByText("原节目说明")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /编辑.*备注|更多操作/ })).toBeNull();
  });

  it("演出时仍可在动作行查看备注", () => {
    programState.current.chapters = [{
      id: "c", name: "开场", items: [{ ...makeChapterItems(1)[0]!, note: "等待幕布落下" }],
    }];
    const EnterShow = () => <button onClick={useConsoleMode().enterShow}>进入演出</button>;
    render(<ConsoleModeProvider><EnterShow /><ProgramPanel variant="control" /></ConsoleModeProvider>);
    fireEvent.click(screen.getByRole("button", { name: "进入演出" }));
    expect(screen.getByRole("treeitem", { name: "S1", description: "等待幕布落下" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /编辑动作备注|更多操作/ })).toBeNull();
  });

  it("control variant shows the loaded chapter and twelve channels", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        { id: "ch-1", name: "章节 1", items: makeChapterItems(13) },
        { id: "ch-2", name: "章节 2", items: makeChapterItems(1) },
      ],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    expect(screen.getByText("当前")).toBeTruthy();
    expect(screen.getByRole("button", { name: "F1", pressed: true })).toBeTruthy();
    expect(screen.getByText("13 项")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /运行 / })).toBeNull();
    expect(screen.queryByRole("button", { name: "序列" })).toBeNull();
    expect(screen.queryByText("强制")).toBeNull();
  });

  it("control variant row click toggles sequence preview", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [{ id: "ch-1", name: "章节 1", items: makeChapterItems(2) }],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    fireEvent.click(screen.getByRole("treeitem", { name: "S1" }));
    expect(togglePreviewMock).toHaveBeenCalledWith(1);
  });

  it("control variant marks only forced sequences", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        {
          id: "ch-1",
          name: "章节 1",
          items: [
            { kind: "sequence", entryId: "row-0", channelIndex: 0, sequence: { id: 1, name: "非强制A", durationMs: 1000 } },
            {
              kind: "sequence", entryId: "row-1", channelIndex: 1,
              sequence: { id: 2, name: "强制B", durationMs: 1000, trajectoryMode: true },
            },
          ],
        },
      ],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    expect(screen.getByRole("treeitem", { name: "非强制A" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    expect(screen.getByRole("treeitem", { name: "强制B，强制轨迹" })).toBeTruthy();
    expect(screen.getByText("强制")).toBeTruthy();
    expect(screen.queryByText("循环")).toBeNull();
  });

  it("control variant marks a looping sequence with 循环", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        {
          id: "ch-1",
          name: "章节 1",
          items: [
            {
              kind: "sequence", entryId: "row-0", channelIndex: 0,
              sequence: { id: 1, name: "循环A", durationMs: 1000, loop: true },
            },
          ],
        },
      ],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    expect(screen.getByRole("treeitem", { name: "循环A，循环" })).toBeTruthy();
    expect(screen.getByText("循环")).toBeTruthy();
  });

  it("authoring shows all twelve channel targets and the selected queue", () => {
    actionBuilderState.current.sequences = [okSequence];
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
            children: Array.from({ length: 13 }, (_, index) => ({
              id: String(index + 1),
              name: `S${index + 1}`,
              type: "sequence" as const,
              channelIndex: index % 12,
              entryId: "row-" + index,
            })),
          },
        ],
      },
    ];
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="authoring" />
      </ConsoleModeProvider>,
    );
    expect(screen.queryByText("当前")).toBeNull();
    expect(screen.queryByText("当前页")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^F\d+$/ })).toHaveLength(12);
    expect(screen.getByText("13 项")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /运行 / })).toBeNull();
    const move = screen.getByRole("button", { name: "移动 S1 到通道" });
    const row = move.closest<HTMLElement>("[draggable=true]")!;
    expect(row.getAttribute("aria-label")).toBe("S1");
    // 动作行与队尾共用宽度，不为触屏滚动再占一列。
    expect(row.parentElement).toBe(screen.getByText("拖入 F1 队尾").parentElement);
    expect(row.classList.contains("touch-pan-y")).toBe(true);
    expect(row.querySelector(".touch-none")).toBeNull();
    fireEvent.click(move);
    const dialog = within(screen.getByRole("dialog", { name: "移动到通道" }));
    fireEvent.click(dialog.getByRole("button", { name: "F2" }));
    fireEvent.click(dialog.getByRole("button", { name: "移入 F2 队尾" }));
    expect(actionBuilderState.current.handleProgramItemMove).toHaveBeenCalledWith("ch-1", 0, 13, 1, "program-a", "row-0");
    expect(screen.getByRole("button", { name: "F2", pressed: true })).toBeTruthy();
    const remove = screen.getByRole("button", { name: "移除 S2" });
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(actionBuilderState.current.handleProgramItemRemove).not.toHaveBeenCalled();
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole("button", { name: "确认移除" }));
    expect(actionBuilderState.current.handleProgramItemRemove).toHaveBeenCalledWith("ch-1", 1, "program-a", "row-1");
  });

  it("long press starts a hold preview and does not toggle on release", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [{ id: "ch-1", name: "章节 1", items: makeChapterItems(1) }],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    const row = screen.getByRole("treeitem", { name: "S1" });
    vi.useFakeTimers();
    fireEvent.pointerDown(row, { button: 0, clientX: 4, clientY: 4 });
    vi.advanceTimersByTime(400);
    expect(startPreviewMock).toHaveBeenCalledWith(1, { autoplay: true, holdMode: true });
    fireEvent.pointerMove(row, { clientX: 30, clientY: 4 });
    expect(stopPreviewMock).toHaveBeenCalledTimes(1);
    expect(fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn() } })).toBe(false);
    fireEvent.pointerUp(row);
    expect(stopPreviewMock).toHaveBeenCalledTimes(1);
    fireEvent.click(row);
    expect(togglePreviewMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("手指按住已在预览，接着移动就结束预览并拖动这一条", () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [{ id: "ch-1", name: "章节 1", items: makeChapterItems(1) }],
    };
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );
    const row = screen.getByRole("treeitem", { name: "S1" });
    vi.useFakeTimers();
    fireEvent.pointerDown(row, { pointerType: "touch", button: 0, clientX: 4, clientY: 4 });
    vi.advanceTimersByTime(400);
    expect(startPreviewMock).toHaveBeenCalledOnce();
    const setData = vi.fn();
    expect(fireEvent.dragStart(row, { dataTransfer: { setData } })).toBe(true);
    expect(stopPreviewMock).toHaveBeenCalledOnce();
    expect(setData).toHaveBeenCalledWith("application/x-console-item", expect.stringContaining('"chapterId":"ch-1"'));
    vi.useRealTimers();
  });
});

describe("控制页的条目操作", () => {
  const renderControl = () => {
    transitionProject();
    return render(<ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>);
  };
  const item = (name: string) => screen.getByRole("menuitem", { name });

  it("编辑直接去动作页，换序按条目身份，都不触发预览", () => {
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "编辑动作 下降" }));
    expect(editSequence).toHaveBeenCalledWith(2);
    openMenu("下降（开场 · F1 · 第 2 项）");
    fireEvent.click(item("上移"));
    openMenu("下降（开场 · F1 · 第 2 项）");
    fireEvent.click(item("下移"));
    expect(programActions.moveItemInChannel.mock.calls).toEqual([["c", "row-1", -1], ["c", "row-1", 1]]);
    expect(togglePreviewMock).not.toHaveBeenCalled();
  });

  it("移到别的通道、移除都先确认，并说明会丢弃的过渡", () => {
    renderControl();
    openMenu("下降（开场 · F1 · 第 2 项）");
    fireEvent.click(item("移动到通道…"));
    let dialog = within(screen.getByRole("dialog", { name: "移动到通道" }));
    fireEvent.click(dialog.getByRole("button", { name: "F3" }));
    expect(dialog.getByText("将同时丢弃 1 个自定义过渡")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "移入 F3 队尾" }));
    expect(programActions.moveItemToChannel).toHaveBeenCalledWith("c", 1, "c", 2, "row-1");
    fireEvent.click(screen.getByRole("button", { name: "F1" }));
    openMenu("下降（开场 · F1 · 第 2 项）");
    fireEvent.click(item("移除…"));
    dialog = within(screen.getByRole("dialog", { name: "移除节目条目" }));
    expect(programActions.removeItem).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "确认移除" }));
    expect(programActions.removeItem).toHaveBeenCalledWith("c", "row-1");
  });

  it("通道里有动作在准备或运行时不能换序、移走；弹窗开着时启动了也拦住", () => {
    const view = renderControl();
    openMenu("复位（开场 · F1 · 第 3 项）");
    fireEvent.click(item("移除…"));
    inUseKeys.add("c/row-0");
    view.rerender(<ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "确认移除" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    openMenu("复位（开场 · F1 · 第 3 项）");
    for (const name of ["上移", "移动到通道…", "移除…"]) expect(item(name).hasAttribute("data-disabled")).toBe(true);
    expect(item("备注…").hasAttribute("data-disabled")).toBe(false);
  });
});

describe("ProgramPanel chapter loading", () => {
  const twoChapters = () => {
    programState.current = {
      id: "program-a",
      name: "节目 A",
      chapters: [
        { id: "ch-1", name: "章节 1", items: makeChapterItems(13) },
        { id: "ch-2", name: "章节 2", items: makeChapterItems(14) },
      ],
    };
  };
  const renderControl = () =>
    render(
      <ConsoleModeProvider>
        <ProgramPanel variant="control" />
      </ConsoleModeProvider>,
    );

  it("点章节名只展开 / 收起，不选中章节", () => {
    twoChapters();
    renderControl();
    expect(screen.getAllByRole("group", { name: "章节通道" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "章节 2" }));
    expect(screen.getAllByRole("group", { name: "章节通道" })).toHaveLength(2);
    expect(programActions.setCurrentChapter).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "章节 2" }));
    expect(programActions.setCurrentChapter).not.toHaveBeenCalled();
  });

  it("点「加载」才选中章节并展开", () => {
    twoChapters();
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "加载章节 章节 2" }));
    expect(programActions.setCurrentChapter).toHaveBeenCalledTimes(1);
    expect(programActions.setCurrentChapter).toHaveBeenCalledWith("ch-2");
    expect(screen.getByRole("button", { name: "章节 2", expanded: true })).toBeTruthy();
  });

  it("已加载的章节显示「当前」，没有「加载」按钮", () => {
    twoChapters();
    renderControl();
    expect(screen.getByText("当前")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "加载章节 章节 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "加载章节 章节 2" })).toBeTruthy();
  });

  it("没加载的章节点通道可查看队列且保留已加载章节", () => {
    twoChapters();
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "章节 2" }));
    fireEvent.click(screen.getAllByRole("button", { name: "F12" })[1]!);
    expect(screen.getByRole("treeitem", { name: "S12" })).toBeTruthy();
    expect(programActions.setCurrentChapter).not.toHaveBeenCalled();
    expect(programActions.nextPage).not.toHaveBeenCalled();
    expect(programActions.prevPage).not.toHaveBeenCalled();
  });

  it("已加载章节内查看不同队列只切换面板显示", () => {
    twoChapters();
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    expect(screen.getByRole("treeitem", { name: "S2" })).toBeTruthy();
    expect(programActions.nextPage).not.toHaveBeenCalled();
    expect(programActions.setCurrentChapter).not.toHaveBeenCalled();
  });

  it("在控制页重命名未加载的章节，保留当前加载和展开状态", () => {
    twoChapters();
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "重命名章节 章节 2" }));
    const input = screen.getByRole("textbox", { name: "章节名称" }) as HTMLInputElement;
    expect(input.value).toBe("章节 2");
    fireEvent.change(input, { target: { value: "  谢幕  " } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(programActions.renameChapter).toHaveBeenCalledWith("ch-2", "谢幕");
    expect(programActions.setCurrentChapter).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "章节 2", expanded: false })).toBeTruthy();
  });

  it("通道备注旁只允许编辑至少有两个条目的通道，重复序列分别计数", () => {
    actionBuilderState.current.programs = [{
      id: "program-a", name: "晚会", type: "program", children: [{
        id: "c1", name: "开场", type: "chapter",
        children: [1, 0, 1].map((channelIndex, index) => ({
          type: "sequence", id: "15", name: "正常序列", channelIndex, entryId: `row-${index}`,
        })),
      }],
    }];
    render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);
    const first = screen.getByRole("button", { name: "编辑通道内过渡 开场 · F1" }) as HTMLButtonElement;
    expect(first.disabled).toBe(true);
    fireEvent.click(first);
    expect(actionBuilderState.current.handleEditChannelTransitions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "F2" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑通道内过渡 开场 · F2" }));
    expect(actionBuilderState.current.handleEditChannelTransitions).toHaveBeenCalledWith("program-a", "c1", 1, 0);
  });

  it("同一 F 编号在不同章节显示各自的备注，清空只保存到所选章节", () => {
    actionBuilderState.current.programs = [{
      id: "program-a", name: "晚会", type: "program", children: [
        { id: "c1", name: "开场", type: "chapter", channelNotes: ["听音乐"], children: [] },
        { id: "c2", name: "谢幕", type: "chapter", channelNotes: ["等导演"], children: [] },
      ],
    }];
    render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);
    fireEvent.click(screen.getByRole("button", { name: "编辑通道备注 谢幕 · F1" }));
    const field = screen.getByRole("textbox", { name: "通道备注" }) as HTMLTextAreaElement;
    expect(field.value).toBe("等导演");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
    expect(actionBuilderState.current.handleChannelNoteChange).toHaveBeenCalledWith("program-a", "c2", 0, "");
    fireEvent.click(screen.getByRole("button", { name: "编辑通道备注 开场 · F1" }));
    expect((screen.getByRole("textbox", { name: "通道备注" }) as HTMLTextAreaElement).value).toBe("听音乐");
  });

  it("在编排页按节目和章节重命名，禁止空名称，取消不修改", () => {
    actionBuilderState.current.programs = [{
      id: "program-2", name: "返场", type: "program",
      children: [{ id: "ch-1", name: "开场", type: "chapter", children: [] }],
    }];
    render(<ConsoleModeProvider><ProgramPanel variant="authoring" /></ConsoleModeProvider>);
    const open = () => fireEvent.click(screen.getByRole("button", { name: "重命名章节 开场" }));
    const input = () => screen.getByRole("textbox", { name: "章节名称" });
    open();
    fireEvent.change(input(), { target: { value: "   " } });
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(actionBuilderState.current.handleChapterRename).not.toHaveBeenCalled();
    open();
    fireEvent.change(input(), { target: { value: "返场开幕" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(actionBuilderState.current.handleChapterRename).toHaveBeenCalledWith("program-2", "ch-1", "返场开幕");
  });

  it("无节目编排权限时控制页隐藏重命名", () => {
    twoChapters();
    render(
      <TestPermissionsProvider permissions={["control.run"]}>
        <ConsoleModeProvider><ProgramPanel variant="control" /></ConsoleModeProvider>
      </TestPermissionsProvider>
    );
    expect(screen.queryByRole("button", { name: /重命名章节/ })).toBeNull();
    expect(screen.getByRole("button", { name: "加载章节 章节 2" })).toBeTruthy();
  });

  it.each(["control", "authoring"] as const)("在 %s 页切换工程时丢弃原章节的草稿", (variant) => {
    twoChapters();
    actionBuilderState.current.programs = [{
      id: "program-a", name: "节目 A", type: "program",
      children: [{ id: "ch-2", name: "章节 2", type: "chapter", children: [] }],
    }];
    documentRef.current = createEmptyDocument({ id: "project-a", name: "场地 A", author: "测试" });
    const panel = () => <ConsoleModeProvider><ProgramPanel variant={variant} /></ConsoleModeProvider>;
    const { rerender } = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "重命名章节 章节 2" }));
    fireEvent.change(screen.getByRole("textbox", { name: "章节名称" }), { target: { value: "场地 A 的谢幕" } });
    documentRef.current = createEmptyDocument({ id: "project-b", name: "场地 B", author: "测试" });
    rerender(panel());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(programActions.renameChapter).not.toHaveBeenCalled();
    expect(actionBuilderState.current.handleChapterRename).not.toHaveBeenCalled();
  });
});
