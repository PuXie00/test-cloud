// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SceneGroupConfig } from "@/app/project/project-document-types";
import { QuickGroupList, QuickGroupMenu } from "./QuickGroupMenu";

const setup = {
  controlledObjects: [{ id: 3 }, { id: 7 }],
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
