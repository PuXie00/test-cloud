// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PanelInput, PanelStatus } from "@shared/panel/types";
import { panel } from "@/app/panel/panel-events";
import { panelLampColor } from "@/app/panel/panel-lights";
import * as focus from "@/app/panel/panel-focus";
import { PanelExecutors } from "./panel-executors";
import type { ChannelTransfer } from "./executors/channel-controls";
import { ConsoleModeProvider } from "../../hooks/use-console-mode";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import type { FaderSlotState } from "../../hooks/use-executor-slots";
import type { ExecCard } from "../../hooks/use-exec-cards";
import { testSessions } from "../../hooks/plc-sessions.fixture";

const online = testSessions({ 1: [7] }, { 1: {} });
const plc = { current: online };
const slot = { chapterId: "ch", index: 0, sequence: { id: 91 }, itemKey: "ch#0#91", phase: "idle", faderValue: 100,
  queuePosition: 1, queueLength: 3, isBusy: false, runOptions: { safeGroup: false } } as FaderSlotState;
const queue = new Map<string, FaderSlotState>();
const setFaderValue = vi.fn();
const cards: ExecCard[] = [];
/** 模型 7 的状态：2 未耦合，16 静止 */
const model = { status: 2, live: true };
const stop = vi.fn();
const close = vi.fn();
const setSpeed = vi.fn();
vi.mock("../../hooks/use-executor-slots", () => ({ useExecutorSlots: () => ({
  faderSlots: [slot], setFaderValue, slotForProgramItem: (key: string) => queue.get(key),
  occupiedSlotForSequence: () => false, preparedSlotForChannel: () => undefined,
}) }));
vi.mock("../../hooks/use-exec-cards", () => ({ useExecCards: () => ({ cards, stop, close, setSpeed }) }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { document: {
  motion: { actionSequences: [
    { id: 91, blocks: [{ kind: "pose", objectId: 7 }] }, { id: 92, blocks: [{ kind: "pose", objectId: 7 }] },
  ] }, setup: { controlledObjects: [], motors: [] },
} } }) }));
vi.mock("@/app/project/project-motion-readiness", () => ({ resolveMotionLaunchBlock: () => null }));
vi.mock("../../hooks/plc-runtime-provider", () => ({ usePlcSessions: () => plc.current }));
vi.mock("../../hooks/use-controlled-objects", () => ({ useControlledObjects: () => ({
  snapshots: [{ descriptor: { id: 7, name: "模型 7" }, live: model.live, modelStatus: model.status }], motorSnapshots: [],
}) }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("routes channel keys like the screen, suppressing held, stale, modal and locked input", async () => {
  let receive!: (event: PanelInput) => void;
  let connection!: (state: PanelStatus) => void;
  const status = { state: "online" as const, session: 8, consoleId: "desk" };
  const lamps = vi.fn();
  const channelLights = vi.spyOn(panel, "setLights");
  window.panelApi = {
    onStatus: (next) => { connection = next; return () => {}; },
    onInput: (next) => { receive = next; return () => {}; },
    getStatus: () => Promise.resolve(status), setLights: lamps,
    setDiagnostic: vi.fn(), setStopTargets: vi.fn(), getStopResult: vi.fn(), getDiagnostics: vi.fn(), startFirmwareUpgrade: vi.fn(),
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
  const navigate = vi.fn();
  const resume = vi.fn();
  const transfer: ChannelTransfer = { active: null, pending: false, stop: vi.fn() };
  const lamp = (control: string) => channelLights.mock.lastCall?.[0].find(lamp => lamp.control === control)?.rgb;
  const view = (allowed: boolean, sessions = online) => {
    plc.current = sessions;
    return <ConsoleModeProvider><TestPermissionsProvider permissions={allowed ? ["control.run"] : []}>
      <PanelExecutors onTrigger={trigger} onNavigate={navigate} onContinue={resume}
        poseValid={() => true} transfer={transfer} />
    </TestPermissionsProvider></ConsoleModeProvider>;
  };
  const offline = testSessions({ 1: [7] }, {});
  const { rerender, unmount } = render(view(true));
  const send = (type: PanelInput["type"], control: string, value = 1, epoch = 8) =>
    act(() => receive({ type, control, value, session: epoch, consoleId: "desk" }));
  send("keyup", "KeyboardLock", 0);
  expect(lamp("Go")).toEqual(panelLampColor("unavailable"));
  // 动作 91 的模型 7 尚未耦合，B 仍亮并转交屏幕共用的准备回调。
  expect(lamp("B1")).toEqual(panelLampColor("available"));
  send("keydown", "B1", 1, 7);
  send("keydown", "A1"); send("keydown", "A1");
  expect(lamp("A1")).toEqual(panelLampColor("pressed"));
  send("keyup", "A1");
  expect(lamp("A1")).toEqual(panelLampColor("available"));
  send("keydown", "C1"); send("keyup", "C1");
  expect(navigate.mock.calls).toEqual([[0, -1], [0, 1]]);
  expect(trigger).not.toHaveBeenCalled();
  send("keydown", "B1"); send("keydown", "B1");
  expect(trigger.mock.calls).toEqual([[0, 91]]);
  slot.phase = "ready";
  slot.readySessions = online.current;
  slot.members = [7];
  rerender(view(true));
  expect(lamp("B1")).toEqual(panelLampColor("unavailable"));
  send("keyup", "B1");
  send("keydown", "B1");
  expect(trigger).toHaveBeenCalledTimes(1);
  model.status = 16;
  rerender(view(true));
  send("keydown", "B1");
  expect(trigger).toHaveBeenCalledTimes(1);
  send("keyup", "B1");
  expect(lamp("B1")).toEqual(panelLampColor("active"));
  send("keydown", "B1"); send("keyup", "B1");
  send("keydown", "C1"); send("keyup", "C1");
  expect(trigger.mock.calls).toEqual([[0, 91], [0, 91]]);
  expect(navigate).toHaveBeenLastCalledWith(0, 1);
  send("faderchange", "Fader1", 0); send("faderchange", "Fader1", 118); send("faderchange", "Fader1", 132);
  expect(setFaderValue.mock.calls).toEqual([["ch#0#91", 104]]);
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  send("keydown", "B1"); send("keyup", "B1"); dialog.remove();
  send("keydown", "KeyboardLock"); send("keydown", "B1"); send("keyup", "KeyboardLock", 0);
  rerender(view(false)); send("keydown", "B1"); send("keyup", "B1");
  rerender(view(true, testSessions({ 1: [7] }, { 1: { basis: "切过仿真" } }))); send("keydown", "B1");
  expect(trigger).toHaveBeenCalledTimes(2);
  rerender(view(true));
  send("keydown", "Go"); send("keyup", "Go");
  expect(trigger).toHaveBeenCalledTimes(2);
  rightFocused.mockReturnValue(true);
  vi.mocked(document.hasFocus).mockReturnValue(false);
  const target = right.document.body.appendChild(right.document.createElement("button"));
  target.setAttribute("data-panel-go-target", slot.itemKey);
  target.focus();
  expect(lamp("Go")).toEqual(panelLampColor("active"));
  send("keydown", "Go"); send("keyup", "Go");
  expect(trigger.mock.calls[2]).toEqual([0, 91]);
  document.body.appendChild(dialog);
  send("keydown", "Go"); send("keyup", "Go"); dialog.remove();
  expect(trigger).toHaveBeenCalledTimes(3);
  target.setAttribute("data-panel-go-target", "another-chapter");
  send("keydown", "Go");
  expect(trigger).toHaveBeenCalledTimes(3);
  send("keyup", "Go");
  target.setAttribute("data-panel-go-target", slot.itemKey);
  slot.phase = "idle";
  rerender(view(true));
  send("keydown", "Go"); send("keyup", "Go");
  expect(lamp("Go")).toEqual(panelLampColor("unavailable"));
  expect(trigger).toHaveBeenCalledTimes(3);
  target.remove();
  cards.push({
    id: "current-task", source: { kind: "fader", itemKey: slot.itemKey, slotIndex: 0 },
    status: "running", sequenceId: 91, sequenceHandle: { actionId: 91, deviceId: [1] },
    plcActive: true, run: { state: 4, reportedAt: Date.now() }, speedPercent: 100,
  } as ExecCard);
  rerender(view(true));
  expect(lamp("B1")).toEqual(panelLampColor("running"));
  expect(lamp("D1")).toEqual(panelLampColor("available"));
  send("keydown", "C1"); send("keyup", "C1");
  expect(navigate).toHaveBeenCalledTimes(3);
  // 第二台主控掉线，第一台主控的这列任务仍在运行；停止沿用软件的权限。
  rerender(view(false, offline));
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
  send("keydown", "D1");
  expect(trigger).toHaveBeenCalledTimes(3);
  expect(stop.mock.calls).toEqual([["current-task"], ["current-task"]]);
  send("keyup", "B1");
  cards[0] = { ...cards[0], status: "stopped", plcActive: false };
  const currentSlot = { ...slot };
  Object.assign(slot, queue.values().next().value);
  rerender(view(true));
  expect(lamp("B1")).toEqual(panelLampColor("active"));
  expect(lamp("C1")).toEqual(panelLampColor("unavailable"));
  send("keydown", "D1");
  expect(close).not.toHaveBeenCalled();
  send("keyup", "D1");
  expect(lamp("D1")).toEqual(panelLampColor("available"));
  send("keydown", "D1"); send("keyup", "D1");
  expect(close.mock.calls).toEqual([["current-task"]]);
  expect(stop).toHaveBeenCalledTimes(2);
  send("keydown", "B1"); send("keyup", "B1");
  expect(resume.mock.calls).toEqual([["current-task"]]);
  expect(trigger).toHaveBeenCalledTimes(3);
  cards.length = 0;
  transfer.completedByItem = new Map([[slot.itemKey, { sequenceId: 91, deviceIds: [1] }]]);
  slot.nextSequence = currentSlot.sequence;
  rerender(view(true, offline));
  send("keydown", "C1"); send("keyup", "C1");
  expect(navigate).toHaveBeenCalledTimes(3);
  rerender(view(true));
  expect(lamp("C1")).toEqual(panelLampColor("active"));
  send("keydown", "C1"); send("keyup", "C1");
  expect(navigate).toHaveBeenCalledTimes(4);
  expect(navigate).toHaveBeenLastCalledWith(0, 1);
  transfer.pending = true;
  transfer.active = { phase: "moving", itemKey: slot.itemKey, toItemKey: currentSlot.itemKey };
  rerender(view(true));
  expect(lamp("C1")).toEqual(panelLampColor("running"));
  send("keydown", "C1"); send("keyup", "C1");
  send("keydown", "D1"); send("keyup", "D1");
  expect(navigate).toHaveBeenCalledTimes(4);
  expect(transfer.stop).toHaveBeenCalledOnce();
  transfer.active.phase = "stopping";
  rerender(view(true, offline));
  send("keydown", "D1"); send("keyup", "D1");
  expect(transfer.stop).toHaveBeenCalledTimes(2);
  transfer.active = null;
  transfer.pending = false;
  Object.assign(slot, currentSlot);
  queue.clear();
  slot.chapterId = "other";
  slot.itemKey = "other#next#92";
  rerender(view(true));
  send("keydown", "D1");
  expect(stop).toHaveBeenCalledTimes(2);
  send("keydown", "B1");
  expect(trigger.mock.calls.at(-1)).toEqual([0, 92]);
  unmount();
  frame.remove();
  await Promise.resolve();
  expect(lamps.mock.lastCall![0]).toHaveLength(102);
  expect(lamp("D12")).toEqual(panelLampColor("unavailable"));
  for (const [frame] of channelLights.mock.calls) {
    expect(frame.some(({ control }) => control.startsWith("Fader"))).toBe(false);
  }
});
