import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PanelInput, PanelLamp } from "@shared/panel/types";
import { usePermissions } from "@/app/auth/permissions";
import { buildBusyEntries } from "@/app/hot-standby/ha-busy";
import { useHaProjectSync } from "@/app/hot-standby/ha-project-sync-provider";
import { panel } from "@/app/panel/panel-events";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { resolveMotionLaunchBlock } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useOptionalGoReady } from "../../hooks/go-ready-provider";
import { useExecCards } from "../../hooks/use-exec-cards";
import { useExecutorSlots, type FaderSlotState } from "../../hooks/use-executor-slots";
import { faderToSpeedPercent, speedTopPercent } from "../../hooks/speed-cap";
import { useBuildDebug } from "../build-debug/build-debug-context";
import { channelFeedback, CHANNEL_CONTROLS, pickupFader, type ChannelControl, type PickupState } from "./panel-channel";

const modalSelector = '[role="dialog"]:not([hidden]):not([data-state="closed"]),[role="alertdialog"]:not([hidden]):not([data-state="closed"]),[role="menu"]:not([data-state="closed"])';
const editingSelector = 'input:not([type="range"]),textarea,select,[contenteditable="true"]';
const dark: PanelLamp[] = Array.from({ length: 12 }, (_, index) =>
  CHANNEL_CONTROLS.map((prefix): PanelLamp => ({ control: prefix + (index + 1), rgb: [0, 0, 0] })),
).flat();
const foreground = () => document.hasFocus() && !document.hidden &&
  !document.activeElement?.closest(editingSelector) && !document.querySelector(modalSelector);

export function PanelExecutors({ physicalSession, onTrigger, onCancel, poseValid }: {
  physicalSession: symbol | null;
  onTrigger: (slotIndex: number, sequenceId: number) => void;
  onCancel: (itemKey: string) => void;
  poseValid: (slot: FaderSlotState) => boolean;
}) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  const { faderSlots, setFaderValue } = useExecutorSlots();
  const { cards, stop, setSpeed } = useExecCards();
  const { isLocked } = useConsoleMode();
  const canRun = usePermissions().can("control.run");
  const manual = useOptionalGoReady();
  const manualGoActive = !!manual && manual.state.phase !== "idle";
  const { currentProject } = useProject();
  const doc = currentProject?.document;
  const { coupledObjectIds } = useBuildDebug();
  const { snapshot } = useHaProjectSync();
  const occupied = useMemo(() => new Set(buildBusyEntries(snapshot.peerHolders, doc?.setup ?? null).map((item) => item.id)), [doc?.setup, snapshot.peerHolders]);
  const availability = useMemo(() => faderSlots.map((slot) => {
    const id = slot.sequence?.id;
    const seq = doc?.motion.actionSequences.find((source) => source.id === id);
    const objects = seq ? [...sequenceObjectIds(seq)] : [];
    return {
      owned: !objects.some((object) => occupied.has(object)),
      launchable: !!doc && !!seq && !resolveMotionLaunchBlock(doc, "sequence", seq.id) &&
        objects.every((object) => coupledObjectIds.has(object)),
    };
  }), [doc, faderSlots, occupied, coupledObjectIds]);
  const rows = faderSlots.map((slot, index) => {
    const task = cards.find((card) => card.source.kind === "fader" && card.source.itemKey === slot.itemKey);
    const conflicting = cards.some((card) => card !== task && card.sequenceId === slot.sequence?.id &&
      (card.status === "running" || card.status === "paused" || card.status === "stopping"));
    return {
      slot, task,
      hasSequence: !!slot.sequence,
      allowed: canRun && !isLocked && !!physicalSession && availability[index].owned,
      // 已绑定的任务采用任务卡和热备现有停机规则，独立于新运动的许可及其他主控的在线状态。
      mayStop: !isLocked && !!task?.sequenceHandle && task.sequenceHandle.actionId === slot.sequence?.id,
      blocked: !availability[index].launchable || conflicting || (slot.phase === "ready" &&
        (slot.readyPhysicalSession !== physicalSession || !poseValid(slot))),
      phase: slot.phase, busy: slot.isBusy, forced: slot.sequence?.trajectoryMode === true,
    };
  });
  const current = useRef({ rows, onTrigger, onCancel, stop, setSpeed, setFaderValue, manualGoActive });
  const memory = useRef(new Map<string, PickupState>());
  const refresh = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    current.current = { rows, onTrigger, onCancel, stop, setSpeed, setFaderValue, manualGoActive };
    refresh.current();
  });
  useEffect(() => {
    const pickup = memory.current;
    pickup.clear();
    if (status.state !== "online") return;
    const active = () => panel.getStatus().state === "online" && !panel.isKeyLocked() && foreground();
    let previousFocus = false;
    const goTarget = () => {
      const key = document.activeElement?.getAttribute("data-panel-go-target");
      return key ? current.current.rows.find((entry) => entry.slot.itemKey === key) : undefined;
    };
    const clearLights = () => panel.setLights(current.current.manualGoActive ? dark : [...dark, { control: "Go", rgb: [0, 0, 0] }]);
    const publish = () => {
      const focused = active();
      if (!focused) {
        if (previousFocus) pickup.clear();
        previousFocus = false;
        clearLights();
        return;
      }
      previousFocus = true;
      const lights: PanelLamp[] = [];
      const selected = goTarget();
      let goLight: PanelLamp = { control: "Go", rgb: [0, 0, 0] };
      for (const row of current.current.rows) {
        const feedback = channelFeedback(row, Date.now());
        if (selected === row && feedback.commands.B) goLight = { control: "Go", rgb: feedback.lights.B };
        const control = "Fader" + (row.slot.index + 1);
        const binding = row.slot.itemKey + "/" + (row.task?.id ?? "ready");
        if (!feedback.commands.Fader || pickup.get(control)?.binding !== binding) pickup.delete(control);
        for (const key of CHANNEL_CONTROLS) {
          lights.push({ control: key + (row.slot.index + 1), rgb: feedback.lights[key] });
        }
      }
      if (!current.current.manualGoActive) lights.push(goLight);
      panel.setLights(lights);
    };
    const input = ({ detail }: CustomEvent<PanelInput>) => {
      if (!active() || detail.session !== status.session || detail.consoleId !== status.consoleId) return;
      if (panel.getStatus().stopBlocked && !/^D(?:[1-9]|1[0-2])$/.test(detail.control)) return;
      if (detail.control === "Go" && detail.type === "keydown") {
        const { manualGoActive, onTrigger } = current.current;
        const row = goTarget();
        if (!manualGoActive && row && row.slot.sequence && channelFeedback(row, Date.now()).commands.B) {
          onTrigger(row.slot.index, row.slot.sequence.id);
        }
        return;
      }
      const match = /^(A|B|C|D|Fader)([1-9]|1[0-2])$/.exec(detail.control);
      if (!match) return;
      const control = match[1] as ChannelControl;
      const index = Number(match[2]) - 1;
      const { rows, onTrigger, onCancel, stop, setSpeed, setFaderValue } = current.current;
      const row = rows[index];
      if (!row?.slot.sequence || !channelFeedback(row, Date.now()).commands[control]) return;
      const { slot, task } = row;
      if (control === "Fader") {
        if (detail.type !== "faderchange") return;
        const cap = task?.maxSpeedPercent ?? slot.maxSpeedPercent;
        let target = slot.faderValue;
        if (task && faderToSpeedPercent(target, cap) !== task.speedPercent) {
          target = task.speedPercent <= 100 ? task.speedPercent :
            Math.round(100 + 100 * (task.speedPercent - 100) / (speedTopPercent(cap) - 100));
        }
        const value = pickupFader(pickup, detail.control, slot.itemKey + "/" + (task?.id ?? "ready"), detail.value, target);
        if (value !== null) {
          setFaderValue(slot.itemKey, value);
          if (task) setSpeed(task.id, faderToSpeedPercent(value, cap));
        }
      } else if (detail.type === "keydown") {
        if (control === "A" || control === "B") onTrigger(index, row.slot.sequence.id);
        else if (control === "C") onCancel(slot.itemKey);
        else if (task) stop(task.id);
      }
    };
    const clear = () => { pickup.clear(); publish(); };
    refresh.current = publish;
    publish();
    // 慢呼吸的准备灯和过期的 PLC 遥测不依赖另一次操作来刷新。
    const timer = window.setInterval(publish, 160);
    panel.addEventListener("keydown", input);
    panel.addEventListener("faderchange", input);
    panel.addEventListener("contextchange", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("focus", clear);
    document.addEventListener("focusin", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      refresh.current = () => {};
      pickup.clear();
      clearInterval(timer);
      panel.removeEventListener("keydown", input);
      panel.removeEventListener("faderchange", input);
      panel.removeEventListener("contextchange", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("focus", clear);
      document.removeEventListener("focusin", clear);
      document.removeEventListener("visibilitychange", clear);
      clearLights();
    };
  }, [status.state, status.consoleId, status.session, physicalSession]);
  return null;
}
