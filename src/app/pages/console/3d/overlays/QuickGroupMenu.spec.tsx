// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodeControlType } from "@/app/project/control-type-code";
import type { SceneGroupConfig } from "@/app/project/project-document-types";
import { createPoseEditStore, PoseEditStoreContext } from "../../components/action-builder/pose-edit-store";
import { QuickGroupList, QuickGroupMenu } from "./QuickGroupMenu";

const LIFT = encodeControlType("singlePointMove");
const PROP = encodeControlType("staticProp");
const BLUE = "#2286ee";
const YELLOW = "#d0bd03";
const setup = {
  controlledObjects: [
    { id: 3, color: BLUE, controlType: LIFT },
    { id: 7, color: BLUE, controlType: LIFT },
  ],
  scene: { groups: [] as SceneGroupConfig[] },
};
let document = { setup };
const replaceSelection = vi.fn();
const clearMotorSelection = vi.fn();
const setTreeFocus = vi.fn();
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: { document },
    runTrackedDocumentUpdate: (_label: string, update: (doc: typeof document) => typeof document) => {
      document = update(document);
      return { ok: true };
    },
  }),
}));
vi.mock("../../hooks/use-selection", () => ({
  useSelection: () => ({ selectedId: 3, multiSelectedIds: [3, 7], replaceSelection, setTreeFocus }),
}));
vi.mock("../Viz3DProvider", () => ({ useViz3DContext: () => ({ clearMotorSelection }) }));
beforeEach(() => {
  document = { setup };
  vi.clearAllMocks();
});
afterEach(cleanup);

it("saves a named selection, recalls it in read-only mode and removes the group", () => {
  const view = render(<QuickGroupMenu canEdit />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "快捷分组" }));
  open();
  fireEvent.change(screen.getByRole("textbox", { name: "分组名称" }), { target: { value: "开场" } });
  fireEvent.click(screen.getByRole("button", { name: "保存（2）" }));
  expect(document.setup.scene.groups).toMatchObject([{ name: "开场", objectIds: [3, 7] }]);
  view.rerender(<QuickGroupMenu canEdit={false} />);
  expect(screen.queryByRole("button", { name: "删除分组 开场" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "开场（2）" }));
  expect(replaceSelection).toHaveBeenCalledWith([3, 7]);
  view.rerender(<QuickGroupMenu canEdit />);
  open();
  fireEvent.click(screen.getByRole("button", { name: "删除分组 开场" }));
  expect(document.setup.scene.groups).toEqual([]);
});

it("只有动作页选了一组才在 3D 里只露出这一组", () => {
  document = { setup: { ...setup, scene: { groups: [{ id: "g", name: "开场", objectIds: [3] }] } } };
  const store = createPoseEditStore();
  const view = render(<PoseEditStoreContext.Provider value={store}><QuickGroupList canEdit={false} /></PoseEditStoreContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: "开场（1）" }));
  expect(store.get().focusIds).toBeNull();
  view.rerender(<PoseEditStoreContext.Provider value={store}><QuickGroupList canEdit={false} focusPicked /></PoseEditStoreContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: "开场（1）" }));
  expect(store.get().focusIds).toEqual([3]);
});

it("按颜色一键选中同色的物体：大小写算同一种，占位物体不算，选好后收起", () => {
  document = { setup: { ...setup, controlledObjects: [
    ...setup.controlledObjects,
    { id: 9, color: YELLOW, controlType: LIFT },
    { id: 11, color: YELLOW.toUpperCase(), controlType: LIFT },
    { id: 12, color: YELLOW, controlType: LIFT },
    { id: 20, color: "#5aa20d", controlType: PROP },
  ] } };
  render(<QuickGroupMenu canEdit={false} />);
  fireEvent.click(screen.getByRole("button", { name: "快捷分组" }));
  const chips = within(screen.getByRole("group", { name: "按颜色选" })).getAllByRole("button");
  expect(chips.map(chip => [chip.textContent, chip.style.backgroundColor, chip.ariaPressed])).toEqual([
    ["2", "rgb(34, 134, 238)", "true"], ["3", "rgb(208, 189, 3)", "false"],
  ]);
  fireEvent.click(chips[1]!);
  expect(clearMotorSelection).toHaveBeenCalledOnce();
  expect(setTreeFocus).toHaveBeenCalledWith(null);
  expect(replaceSelection).toHaveBeenCalledWith([9, 11, 12]);
  expect(screen.queryByRole("group", { name: "按颜色选" })).toBeNull();
});

it("全是一种颜色时不显示颜色这一排", () => {
  render(<QuickGroupMenu canEdit />);
  fireEvent.click(screen.getByRole("button", { name: "快捷分组" }));
  expect(screen.getByRole("textbox", { name: "分组名称" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "按颜色选" })).toBeNull();
});

it("keeps the group list and its feedback on the workspace display", () => {
  document = { setup: { ...setup, scene: { groups: [{ id: "opening", name: "开场", objectIds: [7, 3] }] } } };
  const frame = window.document.createElement("iframe");
  window.document.body.append(frame);
  try {
    const workspace = frame.contentDocument!;
    const container = workspace.createElement("div");
    workspace.body.append(container);
    const view = render(<QuickGroupList canEdit />, { container });
    const list = within(container);
    const group = list.getByRole("button", { name: "开场（2）", pressed: true });
    expect(list.queryByRole("button", { name: "快捷分组" })).toBeNull();
    expect(workspace.activeElement).toBe(workspace.body);

    fireEvent.change(list.getByRole("textbox"), { target: { value: " 开场 " } });
    fireEvent.click(list.getByRole("button", { name: "保存（2）" }));
    expect(list.getByRole("alert").textContent).toBe("分组名称已存在");
    expect(screen.queryByRole("alert")).toBeNull();

    view.rerender(<QuickGroupList canEdit={false} />);
    expect(list.queryByRole("textbox")).toBeNull();
    expect(list.queryByRole("button", { name: "删除分组 开场" })).toBeNull();
    group.focus();
    fireEvent.click(group);
    expect(clearMotorSelection).toHaveBeenCalledOnce();
    expect(setTreeFocus).toHaveBeenCalledWith(null);
    expect(replaceSelection).toHaveBeenCalledWith([7, 3]);
    expect(workspace.activeElement).toBe(group);
    expect(container.contains(group)).toBe(true);
  } finally {
    frame.remove();
  }
});
