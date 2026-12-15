// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SafetyGroupConfig } from "@/app/project/project-document-types";
import { SafetyGroupList, SafetyGroupMenu } from "./SafetyGroupMenu";

const controlledObjects = [
  { id: 3, controlType: 2 }, { id: 7, controlType: 4 }, { id: 9, controlType: 0 },
];
const createDocument = (safetyGroup: SafetyGroupConfig[] = []) => ({
  setup: { controlledObjects, safetyGroup },
});
let doc = createDocument();
let selected: number[];
const replaceSelection = vi.fn();
const clearMotorSelection = vi.fn();
const setTreeFocus = vi.fn();
const retry = vi.fn();
let failedIds: number[];
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: { id: "stage", document: doc },
    runTrackedDocumentUpdate: (_label: string, update: (value: typeof doc) => typeof doc) => {
      doc = update(doc);
      return { ok: true };
    },
  }),
}));
vi.mock("../../hooks/use-selection", () => ({
  useSelection: () => ({
    selectedId: null, multiSelectedIds: selected, replaceSelection, setTreeFocus,
  }),
}));
vi.mock("../Viz3DProvider", () => ({ useViz3DContext: () => ({ clearMotorSelection }) }));
vi.mock("../../hooks/safety-group-sync", async importOriginal => ({
  ...await importOriginal<typeof import("../../hooks/safety-group-sync")>(),
  useSafetyGroupSync: () => ({ pendingIds: failedIds, failedIds, retry }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  doc = createDocument([{ groupId: 1, name: "前区", enable: 1, modelList: [3] }]);
  failedIds = [];
  selected = [3, 7];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const manage = (action: string) => {
  fireEvent.keyDown(screen.getByRole("button", { name: "管理安全组 前区" }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: action }));
};
const enter = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

it("允许跨组复用模型，剔除静态道具和重复选择，跳过尚未下发成功的已删组编号", () => {
  failedIds = [2];
  selected = [3, 3, 7, 9, 99];
  const view = render(<SafetyGroupList canEdit />);
  enter("安全组名称", " 前区 ");
  click("保存（2）");
  expect(screen.getByText("安全组名称已存在")).toBeTruthy();
  expect(doc.setup.safetyGroup).toHaveLength(1);
  enter("安全组名称", " 联动 ");
  click("保存（2）");
  expect(doc.setup.safetyGroup[1]).toEqual({ groupId: 3, name: "联动", enable: 1, modelList: [3, 7] });
  selected = [9];
  view.rerender(<SafetyGroupList canEdit />);
  enter("安全组名称", "道具");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存（0）" }).disabled).toBe(true);
  click("重试删除安全组 #2");
  expect(retry).toHaveBeenCalledWith(2);
});

it("添加、移除、替换成员，停用与重命名均保留成员和组号", () => {
  const view = render(<SafetyGroupList canEdit />);
  manage("添加选中模型");
  expect(doc.setup.safetyGroup[0].modelList).toEqual([3, 7]);
  selected = [7];
  view.rerender(<SafetyGroupList canEdit />);
  manage("移除选中模型");
  expect(doc.setup.safetyGroup[0].modelList).toEqual([3]);
  view.rerender(<SafetyGroupList canEdit />);
  manage("替换为当前选择");
  expect(doc.setup.safetyGroup[0].modelList).toEqual([7]);
  view.rerender(<SafetyGroupList canEdit />);
  fireEvent.click(screen.getByRole("switch", { name: "启用安全组 前区" }));
  view.rerender(<SafetyGroupList canEdit />);
  manage("重命名");
  enter("新安全组名称", " 后区 ");
  click("确认重命名");
  expect(doc.setup.safetyGroup).toEqual([{ groupId: 1, name: "后区", enable: 0, modelList: [7] }]);
});

it("移除全部成员须确认删组，取消不会清空成员，直接删除也需确认", () => {
  render(<SafetyGroupList canEdit />);
  manage("移除选中模型");
  expect(screen.getByRole("alert").textContent).toContain("移除后将没有成员");
  click("取消");
  expect(doc.setup.safetyGroup[0].modelList).toEqual([3]);
  manage("删除安全组");
  expect(doc.setup.safetyGroup).toHaveLength(1);
  click("确认删除");
  expect(doc.setup.safetyGroup).toEqual([]);
});

it("3D 弹窗的管理菜单可以重命名和确认删除，取消不误删", () => {
  render(<SafetyGroupMenu canEdit />);
  click("安全组");
  manage("删除安全组");
  click("取消");
  expect(doc.setup.safetyGroup).toHaveLength(1);
  manage("重命名");
  enter("新安全组名称", "前排");
  click("确认重命名");
  expect(doc.setup.safetyGroup[0].name).toBe("前排");
});

it("只读弹窗允许回选、按集合高亮，禁止修改和重试", () => {
  failedIds = [1];
  selected = [7, 3];
  doc = createDocument([{ groupId: 1, name: "前区", enable: 0, modelList: [3, 7] }]);
  render(<SafetyGroupMenu canEdit={false} />);
  click("安全组");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /管理安全组|重试/ })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
  expect(screen.getByText("下发失败")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "前区（2）", pressed: true }));
  expect(clearMotorSelection).toHaveBeenCalledOnce();
  expect(setTreeFocus).toHaveBeenCalledWith(null);
  expect(replaceSelection).toHaveBeenCalledWith([3, 7]);
  expect(screen.queryByRole("dialog", { name: "安全组" })).toBeNull();
});
