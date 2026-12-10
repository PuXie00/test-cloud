// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PanelInput, PanelStatus } from "@shared/panel/types";
import { panel } from "@/app/panel/panel-events";
import * as focus from "@/app/panel/panel-focus";
import { PanelExecutors } from "./panel-executors";
import { ConsoleModeProvider } from "../../hooks/use-console-mode";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import type { FaderSlotState } from "../../hooks/use-executor-slots";
import type { ExecCard } from "../../hooks/use-exec-cards";

const session = Symbol("PLC");
const slot = { chapterId: "ch", index: 0, sequence: { id: 91 }, itemKey: "ch#0#91", phase: "idle", faderValue: 100 } as FaderSlotState;
const queue = new Map<string, FaderSlotState>();
const setFaderValue = vi.fn();
const cards: ExecCard[] = [];
const stop = vi.fn();
const setSpeed = vi.fn();
vi.mock("../../hooks/use-executor-slots", () => ({ useExecutorSlots: () => ({
  faderSlots: [slot], setFaderValue, slotForProgramItem: (key: string) => queue.get(key),
  occupiedSlotForSequence: () => false, preparedSlotForChannel: () => undefined,
}) }));
vi.mock("../../hooks/use-exec-cards", () => ({ useExecCards: () => ({ cards, stop, setSpeed }) }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { document: {
  motion: { actionSequences: [{ id: 91, blocks: [] }, { id: 92, blocks: [] }] }, setup: { controlledObjects: [], motors: [] },
} } }) }));
vi.mock("@/app/project/project-motion-readiness", () => ({ resolveMotionLaunchBlock: () => null }));
vi.mock("../build-debug/build-debug-context", () => ({ useBuildDebug: () => ({ coupledObjectIds: new Set() }) }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("routes only the allowed physical command, suppressing held, stale, modal and locked input", () => {
  let receive!: (event: PanelInput) => void;
  let connection!: (state: PanelStatus) => void;
  const status = { state: "online" as const, session: 8, consoleId: "desk" };
  const lamps = vi.fn();
  const channelLights = vi.spyOn(panel, "setLights");
  window.panelApi = {
    onStatus: (next) => { connection = next; return () => {}; },
    onInput: (next) => { receive = next; return () => {}; },
    getStatus: () => Promise.resolve(status), setLights: lamps,
  };
  panel.connect();
  connection(status);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const frame = document.body.appendChild(document.createElement("iframe"));
  const right = frame.contentWindow!;
  const rightFocused = vi.spyOn(right.document, "hasFocus").mockReturnValue(false);
  vi.spyOn(right.document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(focus, "usePanelWindows").mockReturnValue([right, window]);
  const trigger = vi.fn();
  const cancel = vi.fn();
  const view = (allowed: boolean, physical: symbol | null = session) => (
    <ConsoleModeProvider><TestPermissionsProvider permissions={allowed ? ["control.run"] : []}>
      <PanelExecutors physicalSession={physical} onTrigger={trigger} onCancel={cancel} poseValid={() => true} />
    </TestPermissionsProvider></ConsoleModeProvider>
  );
  const { rerender, unmount } = render(view(true));
  const send = (type: PanelInput["type"], control: string, value = 1, epoch = 8) =>
    act(() => receive({ type, control, value, session: epoch, consoleId: "desk" }));
  send("keyup", "KeyboardLock", 0);
  send("keydown", "B1");
  send("keydown", "A1", 1, 7);
  expect(trigger).not.toHaveBeenCalled();
  send("keydown", "A1"); send("keydown", "A1");
  expect(trigger.mock.calls).toEqual([[0, 91]]);
  send("keyup", "B1"); send("keyup", "A1");
  slot.phase = "ready";
  slot.readyPhysicalSession = session;
  rerender(view(true));
  send("keydown", "A1");
  send("keydown", "B1"); send("keyup", "B1");
  send("keydown", "C1");
  expect(trigger.mock.calls).toEqual([[0, 91], [0, 91]]);
  expect(cancel.mock.calls).toEqual([["ch#0#91"]]);
  send("faderchange", "Fader1", 0); send("faderchange", "Fader1", 118); send("faderchange", "Fader1", 132);
  expect(setFaderValue.mock.calls).toEqual([["ch#0#91", 104]]);
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  send("keydown", "B1"); send("keyup", "B1"); dialog.remove();
  send("keydown", "KeyboardLock"); send("keydown", "B1"); send("keyup", "KeyboardLock", 0);
  rerender(view(false)); send("keydown", "B1"); send("keyup", "B1");
  rerender(view(true, Symbol("reconnected"))); send("keydown", "B1");
  expect(trigger).toHaveBeenCalledTimes(2);
  rerender(view(true));
  send("keydown", "Go"); send("keyup", "Go");
  expect(trigger).toHaveBeenCalledTimes(2);
  rightFocused.mockReturnValue(true);
  vi.mocked(document.hasFocus).mockReturnValue(false);
  const target = right.document.body.appendChild(right.document.createElement("button"));
  target.setAttribute("data-panel-go-target", slot.itemKey);
  target.focus();
  send("keydown", "Go"); send("keyup", "Go");
  expect(trigger.mock.calls[2]).toEqual([0, 91]);
  document.body.appendChild(dialog);
  send("keydown", "Go"); send("keyup", "Go"); dialog.remove();
  expect(trigger).toHaveBeenCalledTimes(3);
  target.setAttribute("data-panel-go-target", "another-chapter");
  send("keydown", "Go");
  expect(trigger).toHaveBeenCalledTimes(3);
  target.remove();
  cards.push({
    id: "current-task", source: { kind: "fader", itemKey: slot.itemKey, slotIndex: 0 },
    status: "running", sequenceId: 91, sequenceHandle: { actionId: 91, deviceId: [1] },
    plcActive: true, run: { state: 3, reportedAt: Date.now() }, speedPercent: 100,
  } as ExecCard);
  // 第二台主控掉线，第一台主控的这列任务仍在运行；停止沿用软件的权限。
  rerender(view(false, null));
  send("keyup", "B1"); send("keydown", "B1");
  send("faderchange", "Fader1", 124); send("faderchange", "Fader1", 129);
  send("keydown", "D2");
  send("keydown", "D1");
  expect(stop.mock.calls).toEqual([["current-task"]]);
  expect(trigger).toHaveBeenCalledTimes(3);
  expect(setSpeed).not.toHaveBeenCalled();
  send("keyup", "D1"); send("keydown", "KeyboardLock"); send("keydown", "D1");
  expect(stop).toHaveBeenCalledTimes(1);
  send("keyup", "KeyboardLock", 0); send("keyup", "D1");
  queue.set(slot.itemKey, { ...slot });
  slot.itemKey = "ch#next#92";
  slot.sequence = { ...slot.sequence!, id: 92 };
  slot.phase = "idle";
  rerender(view(true));
  send("keydown", "A1"); send("keyup", "A1");
  send("keydown", "D1"); send("keyup", "D1");
  expect(trigger).toHaveBeenCalledTimes(3);
  expect(stop.mock.calls).toEqual([["current-task"], ["current-task"]]);
  queue.clear();
  slot.chapterId = "other";
  slot.itemKey = "other#next#92";
  rerender(view(true));
  send("keydown", "D1");
  expect(stop).toHaveBeenCalledTimes(2);
  send("keydown", "A1");
  expect(trigger.mock.calls.at(-1)).toEqual([0, 92]);
  unmount();
  frame.remove();
  expect(lamps).toHaveBeenLastCalledWith([]);
  expect(channelLights).toHaveBeenLastCalledWith(expect.arrayContaining([{ control: "D12", rgb: [0, 0, 0] }]));
  for (const [frame] of channelLights.mock.calls) {
    expect(frame.some(({ control }) => control.startsWith("Fader"))).toBe(false);
  }
});
