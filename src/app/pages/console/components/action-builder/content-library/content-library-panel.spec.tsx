// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { ContentLibraryPanel } from "./content-library-panel";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import * as touchDrag from "../../use-touch-html-drag";

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "共享斜面",
  trajectoryMode: false,
  blocks: [
    {
      id: "pose-1",
      kind: "pose",
      objectId: 7,
      atMs: 1000,
      pose: { v1: 10, v2: 0, v3: 0 },
    },
    {
      id: "slope-1",
      kind: "static-preset",
      presetId: "static-slope",
      atMs: 2000,
      orderedObjectIds: [7, 8],
      params: { baseV1: 0, stepV1: 100, v2: 0, v3: 0 },
    },
  ],
  segments: [],
};

const { builderState, projectState } = vi.hoisted(() => ({
  builderState: {
    current: {} as Record<string, unknown>,
  },
  projectState: {
    current: null as { document: ReturnType<typeof createEmptyDocument> } | null,
  },
}));

vi.mock("../use-action-builder", () => ({
  useActionBuilder: () => builderState.current,
}));

vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: projectState.current,
  }),
}));

const noop = () => {};

const mockBuilder = (overrides: Record<string, unknown> = {}) => {
  builderState.current = {
    sequences: [sequence],
    draftSequenceIds: new Set<number>(),
    dockMode: "sequence",
    selectedSequenceId: 1,
    programs: [],
    selectedObjectIds: [7],
    handleSequenceSelect: vi.fn(),
    handleCreateSequence: noop,
    handleProgramItemInsert: noop,
    ...overrides,
  };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  projectState.current = null;
});

describe("content library panel", () => {
  beforeEach(() => {
    mockBuilder();
  });

  it("counts authored sequence blocks once and does not read tracks", () => {
    render(<ContentLibraryPanel />);
    expect(screen.getByText("动作序列库")).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "搜索动作序列库" })).toBeTruthy();
    expect(screen.getByRole("listbox", { name: "动作序列库列表" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "共享斜面" }).textContent).toMatch(/2 块/);
    expect(screen.getByRole("button", { name: "共享斜面" }).textContent).not.toMatch(/tracks/i);
  });

  it("序列行占满列表宽度，触控从名称拖动，时长、状态可纵向滚动", () => {
    const startTouchDrag = vi.fn();
    vi.spyOn(touchDrag, "useTouchHtmlDrag").mockReturnValue(startTouchDrag);
    mockBuilder({ draftSequenceIds: new Set([1]) });
    render(<ContentLibraryPanel />);
    const row = screen.getByRole("button", { name: "共享斜面，未保存" });
    const name = screen.getByText("共享斜面");
    const duration = screen.getByText(/2 块/);
    expect(row.parentElement).toBe(screen.getByRole("listbox", { name: "动作序列库列表" }));
    expect(row.draggable).toBe(true);
    expect(row.classList.contains("touch-pan-y")).toBe(true);
    expect(duration.closest(".touch-none")).toBeNull();
    fireEvent.touchStart(duration);
    fireEvent.touchStart(screen.getByText("未保存"));
    expect(startTouchDrag).not.toHaveBeenCalled();
    expect(name.closest(".touch-none")).toBeTruthy();
    fireEvent.touchStart(name);
    expect(startTouchDrag).toHaveBeenCalledOnce();
    expect(builderState.current.handleSequenceSelect).not.toHaveBeenCalled();
  });

  it("只读时名称区域也允许纵向滚动", () => {
    render(<TestPermissionsProvider permissions={[]}><ContentLibraryPanel /></TestPermissionsProvider>);
    const row = screen.getByRole("button", { name: "共享斜面" });
    expect(row.draggable).toBe(false);
    expect(row.querySelector(".touch-none")).toBeNull();
  });

  it("marks a sequence with an unsaved draft", () => {
    mockBuilder({ draftSequenceIds: new Set([1]) });
    render(<ContentLibraryPanel />);
    const row = screen.getByRole("button", { name: "共享斜面，未保存" });
    expect(row.textContent).toMatch(/未保存/);
  });

  it("marks a sequence with no participants as needing repair", () => {
    mockBuilder({
      sequences: [
        {
          id: 1,
          name: "空序列",
          trajectoryMode: false,
          blocks: [],
          segments: [],
        },
      ],
      selectedSequenceId: null,
    });
    render(<ContentLibraryPanel />);
    expect(screen.getByRole("button", { name: "空序列，待修复" })).not.toBeNull();
  });

  it("marks a sequence with blocking validation issues as needing repair", () => {
    const invalid: ActionSequenceConfig = {
      id: 98,
      name: "坏序列",
      trajectoryMode: false,
      blocks: [
        {
          id: "bad-preset",
          kind: "static-preset",
          presetId: "not-a-preset",
          atMs: 1000,
          orderedObjectIds: [7, 8],
          params: { v1: 0, v2: 0, v3: 0 },
        },
      ],
      segments: [],
    };
    const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
    document.motion.actionSequences = [invalid];
    projectState.current = { document };
    mockBuilder({
      sequences: [invalid],
      selectedSequenceId: 98,
    });
    render(<ContentLibraryPanel />);
    expect(screen.getByRole("button", { name: "坏序列，待修复" })).not.toBeNull();
  });

  it("deselects the current sequence when its library row is clicked again", () => {
    render(<ContentLibraryPanel />);
    fireEvent.click(screen.getByRole("button", { name: "共享斜面" }));
    expect(builderState.current.handleSequenceSelect).toHaveBeenCalledWith(null);
  });

  it("selects a different sequence from the library", () => {
    mockBuilder({
      sequences: [
        sequence,
        {
          id: 2,
          name: "第二序列",
          trajectoryMode: false,
          blocks: [],
          segments: [],
        },
      ],
    });
    render(<ContentLibraryPanel />);
    fireEvent.click(screen.getByRole("button", { name: "第二序列，待修复" }));
    expect(builderState.current.handleSequenceSelect).toHaveBeenCalledWith(2);
  });
});

describe("序列库另存、带到其它工程", () => {
  const handleSequenceCopy = vi.fn();
  const handleSequencePaste = vi.fn();

  beforeEach(() => {
    handleSequenceCopy.mockClear();
    handleSequencePaste.mockClear();
  });

  const openMenuOn = (element: Element) => {
    fireEvent.contextMenu(element);
    return screen.findByRole("menu");
  };

  it("从序列右键菜单选择节目章节和 F 通道后追加", async () => {
    const insert = vi.fn();
    mockBuilder({ handleProgramItemInsert: insert, programs: [
      { id: "p1", name: "上半场", children: [{ type: "chapter", id: "c", name: "开场" }] },
      { id: "p2", name: "下半场", children: [{ type: "chapter", id: "c", name: "返场" }] },
    ] });
    render(<ContentLibraryPanel />);
    await openMenuOn(screen.getByRole("button", { name: "共享斜面" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "加入节目通道" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "目标章节" }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "F12" }));
    fireEvent.click(screen.getByRole("button", { name: "加入 F12 队尾" }));
    expect(insert).toHaveBeenCalledWith("c", { kind: "sequence", refId: 1, channelIndex: 11 }, undefined, "p2");
  });

  it("右键一步另存：复制、粘贴、改名合在一个弹窗里", async () => {
    const handleSequenceSaveAs = vi.fn((_id: number, name: string): string | null => name === "谢幕" ? "另存失败" : null);
    mockBuilder({ handleSequenceSaveAs });
    render(<ContentLibraryPanel />);
    await openMenuOn(screen.getByRole("button", { name: "共享斜面" }));
    expect(screen.queryByRole("menuitem", { name: /复制「|粘贴/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "另存「共享斜面」" }));
    expect(screen.getByRole("dialog", { name: "另存「共享斜面」" })).toBeTruthy();
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: "序列名" });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "另存" });
    // 默认名直接能存，也已全选，打字就换掉
    expect(name.value).toBe("共享斜面 (2)");
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, name.value.length]);
    expect(save.disabled).toBe(false);
    fireEvent.change(name, { target: { value: "共享斜面" } });
    expect(screen.getByText("序列名已存在")).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "谢幕" } });
    fireEvent.click(save);
    expect(screen.getByText("另存失败")).toBeTruthy();
    fireEvent.change(name, { target: { value: "斜面 慢" } });
    fireEvent.click(save);
    expect(handleSequenceSaveAs).toHaveBeenLastCalledWith(1, "斜面 慢");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("没有「编辑动作序列」权限时不能另存", async () => {
    mockBuilder({ foreignSequenceName: "外部动作" });
    render(<TestPermissionsProvider permissions={["program.edit"]}><ContentLibraryPanel /></TestPermissionsProvider>);
    await openMenuOn(screen.getByRole("button", { name: "共享斜面" }));
    expect(screen.queryByRole("menuitem", { name: /另存|粘贴/ })).toBeNull();
  });

  it("打开的那一条滚到看得见的位置", () => {
    const scrolled: (string | undefined)[] = [];
    const scrollIntoView = vi.fn(function (this: HTMLElement) { scrolled.push(this.dataset.sequenceId); });
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    const sequences = [sequence, { ...sequence, id: 2, name: "返场" }];
    mockBuilder({ sequences, selectedSequenceId: 2 });
    const view = render(<ContentLibraryPanel />);
    mockBuilder({ sequences, selectedSequenceId: 1 });
    view.rerender(<ContentLibraryPanel />);
    mockBuilder({ sequences, selectedSequenceId: null });
    view.rerender(<ContentLibraryPanel />);
    expect(scrolled).toEqual(["2", "1"]);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("复制到其它工程：复制右键点到的那一条，本工程里不出现粘贴", async () => {
    mockBuilder({ handleSequenceCopy, handleSequencePaste, foreignSequenceName: null });
    render(<ContentLibraryPanel />);
    await openMenuOn(screen.getByRole("button", { name: "共享斜面" }));
    expect(screen.queryByRole("menuitem", { name: /粘贴/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "复制到其它工程" }));
    expect(handleSequenceCopy).toHaveBeenCalledWith(1);
  });

  it.each([true, false])("长按绑定到按下的序列且只开一个菜单（节目编排权限 %s）", async (editable) => {
    mockBuilder({ handleSequenceCopy, sequences: [sequence, { ...sequence, id: 2, name: "返场" }] });
    render(<TestPermissionsProvider permissions={editable ? ["program.edit"] : []}><ContentLibraryPanel /></TestPermissionsProvider>);
    fireEvent.pointerDown(screen.getByText("返场"), { pointerType: "touch", button: 0 });
    await screen.findByRole("menu");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(Boolean(screen.queryByRole("menuitem", { name: "加入节目通道" }))).toBe(editable);
    fireEvent.click(screen.getByRole("menuitem", { name: "复制到其它工程" }));
    expect(handleSequenceCopy).toHaveBeenCalledWith(2);
  });

  it("在别的工程里可以粘贴，空白处也行；空白处没有可另存、复制的", async () => {
    mockBuilder({ handleSequenceCopy, handleSequencePaste, foreignSequenceName: "外部动作" });
    render(<ContentLibraryPanel />);
    await openMenuOn(screen.getByRole("listbox", { name: "动作序列库列表" }));
    for (const name of ["另存", "复制到其它工程"]) {
      expect(screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
    }
    fireEvent.click(screen.getByRole("menuitem", { name: "粘贴「外部动作」" }));
    expect(handleSequencePaste).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl+C / V to the timeline even when a row has focus", () => {
    mockBuilder({ handleSequenceCopy, handleSequencePaste, foreignSequenceName: "外部动作" });
    render(<ContentLibraryPanel />);
    const row = screen.getByRole("button", { name: "共享斜面" });
    expect(fireEvent.keyDown(row, { key: "c", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: "v", metaKey: true })).toBe(true);
    expect(handleSequenceCopy).not.toHaveBeenCalled();
    expect(handleSequencePaste).not.toHaveBeenCalled();
  });

  it("shows no shortcut hints in the sequence menu", async () => {
    mockBuilder({ handleSequenceCopy, handleSequencePaste, foreignSequenceName: "外部动作" });
    render(<ContentLibraryPanel />);
    await openMenuOn(screen.getByRole("button", { name: "共享斜面" }));
    expect(screen.getByRole("menuitem", { name: /^复制/ }).textContent).toBe("复制到其它工程");
    expect(screen.getByRole("menuitem", { name: /^粘贴/ }).textContent).toBe("粘贴「外部动作」");
  });
});

describe("content library rename", () => {
  const second: ActionSequenceConfig = {
    id: 2,
    name: "第二序列",
    trajectoryMode: false,
    blocks: [],
    segments: [],
  };
  const handleRenameSequence = vi.fn(() => null);

  beforeEach(() => {
    handleRenameSequence.mockClear();
    mockBuilder({ sequences: [sequence, second], handleRenameSequence });
  });

  it("renames the selected sequence when its name is clicked, without deselecting it", () => {
    render(<ContentLibraryPanel />);
    fireEvent.click(screen.getByText("共享斜面"));
    expect(builderState.current.handleSequenceSelect).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "序列名" });
    expect((input as HTMLInputElement).value).toBe("共享斜面");

    fireEvent.change(input, { target: { value: "第二序列" } });
    expect(screen.getByText("序列名已存在")).toBeTruthy();
    expect((screen.getByRole("button", { name: "确定" }) as HTMLButtonElement).disabled).toBe(true);
    // 输入时不截断（输入法拼写中的拼音也在 value 里），超长只提示并禁用确定
    const overlong = "一".repeat(16);
    fireEvent.change(input, { target: { value: overlong } });
    expect((input as HTMLInputElement).value).toBe(overlong);
    expect(screen.getByText("序列名不能超过 15 个字符")).toBeTruthy();
    expect((screen.getByRole("button", { name: "确定" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "kaichangdongzuo" } });
    expect(screen.queryByText("序列名不能超过 15 个字符")).toBeNull();
    fireEvent.change(input, { target: { value: "新名字" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(handleRenameSequence).toHaveBeenCalledWith("新名字", 1);
  });

  it("selects an unselected sequence when its name is clicked instead of renaming", () => {
    render(<ContentLibraryPanel />);
    fireEvent.click(screen.getByText("第二序列"));
    expect(builderState.current.handleSequenceSelect).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("textbox", { name: "序列名" })).toBeNull();
  });

  it("renames the right-clicked sequence from the menu, even if it is not selected", async () => {
    render(<ContentLibraryPanel />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "第二序列，待修复" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "重命名「第二序列」" }));
    const input = await screen.findByRole("textbox", { name: "序列名" });
    expect((input as HTMLInputElement).value).toBe("第二序列");
    fireEvent.change(input, { target: { value: "改过的" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(handleRenameSequence).toHaveBeenCalledWith("改过的", 2);
    expect(builderState.current.handleSequenceSelect).not.toHaveBeenCalled();
  });

  it("has no rename on empty space", async () => {
    render(<ContentLibraryPanel />);
    fireEvent.contextMenu(screen.getByRole("listbox", { name: "动作序列库列表" }));
    const rename = await screen.findByRole("menuitem", { name: "重命名" });
    expect(rename.getAttribute("aria-disabled")).toBe("true");
  });
});
