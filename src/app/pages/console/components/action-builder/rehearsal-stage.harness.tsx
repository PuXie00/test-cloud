import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import type { PoseBlock } from "@/app/project/action-sequence/types";
import type { ProjectAPI } from "@/types/electron";
import type { ProjectDocument } from "@/app/project/project-document-types";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { ProjectProvider } from "@/app/project/project-provider";
import { createMemoryProjectAPI, documentToTestRecord } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ConsoleNavProvider } from "@/app/pages/console/hooks/use-console-nav";
import { ProgramProvider } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider } from "@/app/pages/console/hooks/use-project-store";
import { SelectionProvider } from "@/app/pages/console/hooks/selection-provider";
import { useSelection } from "@/app/pages/console/hooks/use-selection";
import type { ActionBuilderContextValue } from "./action-builder-context-types";
import { ActionBuilderProvider } from "./action-builder-context";
import { ActionBuilderRightSidebar } from "./action-builder-right-sidebar";
import { ActionBuilderSelectionSync } from "./action-builder-selection-sync";
import { EditorDock } from "./editor-dock/editor-dock";
import { usePoseEditStore, type PoseEditStore } from "./pose-edit-store";
import { rehearsalDocument } from "./rehearsal-stage.fixture";
import { selectionBlockIds } from "./sequence-selection";
import { installTimelinePaneWidth } from "./timeline/timeline-test-helpers";
import { useActionBuilder } from "./use-action-builder";

/**
 * 动作页的时间轴和右侧面板接上真实的工程、选中和撤销，像操作员那样点。3D 不在里面。
 * 用的测试要自己 mock sonner 和 @/app/viz3d，并在结束时 closeStage。
 */
type Handles = {
  builder: ActionBuilderContextValue;
  project: ReturnType<typeof useProject>;
  selection: ReturnType<typeof useSelection>;
  store: PoseEditStore;
};
const handles: { current: Handles | null } = { current: null };

const Probe = () => {
  handles.current = {
    builder: useActionBuilder(), project: useProject(), selection: useSelection(), store: usePoseEditStore(),
  };
  return null;
};

export const builder = () => handles.current!.builder;
export const store = () => handles.current!.store;
export const selection = () => handles.current!.selection;

let restorePaneWidth: (() => void) | undefined;

export const openStage = async ({ sequence, edit }: { sequence: string; edit?: (document: ProjectDocument) => void }) => {
  const document = rehearsalDocument();
  edit?.(document);
  const record = documentToTestRecord(document);
  restorePaneWidth = installTimelinePaneWidth();
  // jsdom 没有指针捕获，数值框靠它分清点和拖
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => true,
  });
  window.sessionStorage.clear();
  window.projectAPI = createMemoryProjectAPI([record]) as unknown as ProjectAPI;
  window.csocketApi = new Proxy({}, {
    get: () => async () => ({ ok: true as const, data: { success: true as const } }),
  }) as unknown as Window["csocketApi"];
  render(
    <SelectionProvider>
      <ProjectProvider>
        <DisplayLengthUnitProvider>
          <ProjectStoreProvider>
            <ProgramProvider>
              <ActionBuilderProvider>
                <ConsoleNavProvider activeNav="sequences" navigate={() => {}}>
                  <ActionBuilderSelectionSync />
                  <EditorDock />
                  <ActionBuilderRightSidebar />
                  <Probe />
                </ConsoleNavProvider>
              </ActionBuilderProvider>
            </ProgramProvider>
          </ProjectStoreProvider>
        </DisplayLengthUnitProvider>
      </ProjectProvider>
    </SelectionProvider>,
  );
  await waitFor(() => expect(handles.current?.project.loading).toBe(false));
  await act(async () => {
    await handles.current!.project.openProject(record.folderName);
  });
  await waitFor(() => expect(builder().sequences.length).toBeGreaterThan(0));
  openSequence(sequence);
};

export const closeStage = () => {
  restorePaneWidth?.();
  for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
    Reflect.deleteProperty(window.HTMLElement.prototype, name);
  }
  handles.current = null;
  Reflect.deleteProperty(window, "projectAPI");
  Reflect.deleteProperty(window, "csocketApi");
};

export const openSequence = (name: string) =>
  act(() => builder().handleSequenceSelect(builder().sequences.find((item) => item.name === name)!.id));

export const timeline = () => within(document.querySelector<HTMLElement>('[data-guide="console-action-timeline"]')!);
export const panel = () => within(document.querySelector<HTMLElement>("aside")!);
export const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** 点一格：组名和时刻，如 tapCell("球阵 · 花开") */
export const cell = (name: string) => timeline().getByRole("button", { name: new RegExp(`^${name}`) });
export const tap = (element: Element, init?: MouseEventInit) => fireEvent.click(element, init);
export const press = (name: string | RegExp, init?: MouseEventInit) => tap(panel().getByRole("button", { name }), init);
export const openTab = (name: string) => tap(panel().getByRole("tab", { name }));

/** 填数回车，像在输入框里敲一样。绝对值那种要先点一下才变成输入框 */
export const fill = (label: string, value: number | string) => {
  const find = () => panel().queryByLabelText<HTMLInputElement>(label, { selector: "input" });
  if (!find()) {
    const readout = panel().getByLabelText(label);
    fireEvent.pointerDown(readout, { button: 0, clientX: 0 });
    fireEvent.pointerUp(readout, { button: 0, clientX: 0 });
  }
  const field = find()!;
  act(() => field.focus());
  fireEvent.change(field, { target: { value: String(value) } });
  fireEvent.keyDown(field, { key: "Enter" });
};

/** 换到「相对」页；全是预设时只有这一页，没有页签 */
export const openRelative = () => {
  const tab = panel().queryByRole("tab", { name: "相对" });
  if (tab) tap(tab);
};
/** 相对页里填加减，往上为正 */
export const lift = (up: number, label = "虚轴1") => {
  openRelative();
  fill(label, up);
};
/** 相对页里点一下“升高” */
export const raise = (up: 1 | 50 | 100, label = "虚轴1") => {
  openRelative();
  press(`${label} 升高 ${up}`);
};

/** 在时间轴上按着横着拖这么多秒 */
export const dragBy = (element: Element, seconds: number) => {
  const px = seconds * builder().timelinePxPerSecond;
  fireEvent.pointerDown(element, { clientX: 400, button: 0 });
  fireEvent.pointerMove(window, { clientX: 400 + px / 2 });
  fireEvent.pointerMove(window, { clientX: 400 + px });
  fireEvent.pointerUp(window, { clientX: 400 + px });
  // 浏览器松手后还会补一次 click
  if (element.isConnected) fireEvent.click(element);
};
/** 标尺上的一下 */
export const moment = (name: string) => timeline().getByRole("button", { name: new RegExp(`^时刻 ${name}`) });
export const groupLabel = (name: string) => document.querySelector(`[data-group-label="${name}"] button[aria-pressed]`)!;

/** 在小图上按着拖：给的是小图里的坐标（宽 280） */
export const dragOnMap = (target: Element | null, from: [number, number], to: [number, number], init: MouseEventInit = {}) => {
  const map = document.querySelector<SVGSVGElement>("[data-stage-view]")!;
  const height = Number(map.style.height.replace("px", ""));
  map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 280, height, right: 280, bottom: height, x: 0, y: 0 }) as DOMRect;
  fireEvent.pointerDown(target ?? map, { clientX: from[0], clientY: from[1], button: 0, ...init });
  fireEvent.pointerMove(window, { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2 });
  fireEvent.pointerMove(window, { clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(window, { clientX: to[0], clientY: to[1] });
};
/** 点小图上的一台 */
export const tapOnMap = (objectId: number, init?: MouseEventInit) => {
  const shape = map.dot(objectId).querySelector("circle, rect")!;
  const number = (name: string) => Number(shape.getAttribute(name) ?? 0);
  const at: [number, number] = [number("cx") || number("x") + number("width") / 2, number("cy") || number("y") + number("height") / 2];
  dragOnMap(shape, at, at, init);
};
/** 在 3D 空白处点一下：谁也不选 */
export const pickNobody = () => act(() => selection().replaceSelection([]));

export const map = {
  dot: (objectId: number) => document.querySelector(`[data-stage-dot="${objectId}"]`)!,
  column: (index: number) => document.querySelector(`[data-column="${index}"]`)!,
  row: (index: number) => document.querySelector(`[data-row="${index}"]`)!,
  shape: (handle: "start" | "middle" | "end") => document.querySelector(`[data-shape-handle="${handle}"]`)!,
  order: () => document.querySelector("[data-order-handle]")!,
  /** 小图上实心的是哪几台 */
  on: () => [...document.querySelectorAll("[data-stage-dot][data-on]")].map((dot) => Number(dot.getAttribute("data-stage-dot"))),
};

export type PoseLook = { atMs: number; v1?: number; v2?: number; v3?: number };
/** 每个位姿现在什么样，按「标签-模型」 */
export const poses = (): Map<string, PoseLook> =>
  new Map(
    builder().sequence!.blocks.flatMap((block) =>
      block.kind === "pose" ? [[block.id, { atMs: block.atMs, ...block.pose }] as const] : [],
    ),
  );
export const poseAt = (tag: string, objectId: number): PoseBlock =>
  builder().sequence!.blocks.find((block): block is PoseBlock => block.kind === "pose" && block.id === `${tag}-${objectId}`)!;

/** 和改之前比，动过的位姿 */
export const changedSince = (before: Map<string, PoseLook>): string[] =>
  [...poses()].flatMap(([id, look]) => (JSON.stringify(before.get(id)) === JSON.stringify(look) ? [] : [id])).sort();

export const selectedBlockIds = () => selectionBlockIds(builder().selection);
export const undo = () => act(() => void builder().handleUndoEdit());
