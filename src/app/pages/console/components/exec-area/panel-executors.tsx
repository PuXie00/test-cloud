import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PanelInput, PanelLamp } from "@shared/panel/types";
import { usePermissions } from "@/app/auth/permissions";
import { buildBusyEntries } from "@/app/hot-standby/ha-busy";
import { useHaProjectSync } from "@/app/hot-standby/ha-project-sync-provider";
import { panel } from "@/app/panel/panel-events";
import { readPanelFocus, subscribePanelFocus, usePanelWindows } from "@/app/panel/panel-focus";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { resolveMotionLaunchBlock } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useOptionalGoReady } from "../../hooks/go-ready-provider";
import { useExecCards } from "../../hooks/use-exec-cards";
import { useExecutorSlots, type FaderSlotState } from "../../hooks/use-executor-slots";
import { faderToSpeedPercent, speedPercentToFader } from "../../hooks/speed-cap";
import { blocksChannelNavigation, execCardActionId } from "../../hooks/exec-card-run-status";
import { resolveChannelCardOwners } from "./channel-card-owners";
import { useBuildDebug } from "../build-debug/build-debug-context";
import { channelFeedback, CHANNEL_CONTROLS, pickupFader, type ChannelControl, type PickupState } from "./panel-channel";

const dark: PanelLamp[] = Array.from({ length: 12 }, (_, index) =>
  CHANNEL_CONTROLS.map((prefix): PanelLamp => ({ control: prefix + (index + 1), rgb: [0, 0, 0] })),
).flat();

export function PanelExecutors({ physicalSession, onTrigger, onCancel, poseValid }: {
  physicalSession: symbol | null;
  onTrigger: (slotIndex: number, sequenceId: number) => void;
  onCancel: (itemKey: string) => void;
  poseValid: (slot: FaderSlotState) => boolean;
}) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  const windows = usePanelWindows();
  const { faderSlots, setFaderValue, slotForProgramItem, occupiedSlotForSequence, preparedSlotForChannel } = useExecutorSlots();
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
  const owners = resolveChannelCardOwners(cards, faderSlots, slotForProgramItem);
  const rows = faderSlots.map((slot, index) => {
    const channel = owners.filter((entry) => entry.slot?.chapterId === slot.chapterId && entry.slot?.index === slot.index);
    const selected = channel.find((entry) => entry.slot?.itemKey === slot.itemKey);
    const active = channel.find((entry) => blocksChannelNavigation(entry.card));
    const owner = active ?? selected;
    const task = owner?.card;
    const sequenceId = slot.sequence?.id;
    const conflicting = channel.length > 1 || (active && active !== selected) || (sequenceId !== undefined && (
      occupiedSlotForSequence(sequenceId, slot.itemKey, preparedSlotForChannel(slot)?.itemKey) ||
      cards.some((card) => card !== channel[0]?.card && execCardActionId(card) === sequenceId)
    ));
    return {
      slot, task,
      hasSequence: !!slot.sequence,
      allowed: canRun && !isLocked && !!physicalSession && availability[index].owned,
      // 已绑定的任务采用任务卡和热备现有停机规则，独立于新运动的许可及其他主控的在线状态。
      mayStop: !isLocked && !!task?.sequenceHandle && task.sequenceHandle.actionId === owner?.slot?.sequence?.id,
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
    const active = (focus: ReturnType<typeof readPanelFocus>) =>
      panel.getStatus().state === "online" && !panel.isKeyLocked() && !!focus.document && !focus.editing && !focus.hasModal;
    let previousFocus = false;
    const goTarget = (focus: ReturnType<typeof readPanelFocus>) => {
      const key = focus.activeElement?.closest("[data-panel-go-target]")?.getAttribute("data-panel-go-target");
      return key ? current.current.rows.find((entry) => entry.slot.itemKey === key) : undefined;
    };
    const clearLights = () => panel.setLights(current.current.manualGoActive ? dark : [...dark, { control: "Go", rgb: [0, 0, 0] }]);
    const publish = () => {
      const focus = readPanelFocus(windows);
      const focused = active(focus);
      if (!focused) {
        if (previousFocus) pickup.clear();
        previousFocus = false;
        clearLights();
        return;
      }
      previousFocus = true;
      const lights: PanelLamp[] = [];
      const selected = goTarget(focus);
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
      const focus = readPanelFocus(windows);
      if (!active(focus) || detail.session !== status.session || detail.consoleId !== status.consoleId) return;
      if (panel.getStatus().stopBlocked && !/^D(?:[1-9]|1[0-2])$/.test(detail.control)) return;
      if (detail.control === "Go" && detail.type === "keydown") {
        const { manualGoActive, onTrigger } = current.current;
        const row = goTarget(focus);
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
          target = speedPercentToFader(task.speedPercent, cap);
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
    const unsubscribeFocus = subscribePanelFocus(windows, clear);
    return () => {
      refresh.current = () => {};
      pickup.clear();
      clearInterval(timer);
      panel.removeEventListener("keydown", input);
      panel.removeEventListener("faderchange", input);
      panel.removeEventListener("contextchange", clear);
      unsubscribeFocus();
      clearLights();
    };
  }, [status.state, status.consoleId, status.session, physicalSession, windows]);
  return null;
}
