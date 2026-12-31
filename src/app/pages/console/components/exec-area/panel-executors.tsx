import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { PanelInput, PanelLamp } from "@shared/panel/types";
import { usePermissions } from "@/app/auth/permissions";
import { buildBusyEntries } from "@/app/hot-standby/ha-busy";
import { useHaProjectSync } from "@/app/hot-standby/ha-project-sync-provider";
import { panel } from "@/app/panel/panel-events";
import { panelLampColor, type PanelLampState } from "@/app/panel/panel-lights";
import { readPanelFocus, subscribePanelFocus, usePanelWindows } from "@/app/panel/panel-focus";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { resolveMotionLaunchBlock } from "@/app/project/project-motion-readiness";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { useProject } from "@/app/project/use-project";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useOptionalGoReady } from "../../hooks/go-ready-provider";
import { useExecCards } from "../../hooks/use-exec-cards";
import { useExecutorSlots, type FaderSlotState } from "../../hooks/use-executor-slots";
import { splitMembers, useMemberProblems } from "../../hooks/member-problems";
import { usePlcSessions } from "../../hooks/plc-runtime-provider";
import { isPreparationStale } from "../../hooks/plc-sessions";
import { faderToSpeedPercent, speedPercentToFader } from "../../hooks/speed-cap";
import { execCardActionId } from "../../hooks/exec-card-run-status";
import { resolveChannelCardOwners } from "./channel-card-owners";
import { channelControls, type ChannelTransfer } from "./executors/channel-controls";
import { channelFeedback, CHANNEL_BUTTONS, pickupFader, type ChannelControl, type PickupState } from "./panel-channel";

const backlights: PanelLamp[] = Array.from({ length: 12 }, (_, index) =>
  CHANNEL_BUTTONS.map((prefix): PanelLamp => ({ control: prefix + (index + 1), rgb: panelLampColor("unavailable") })),
).flat();

export function PanelExecutors({ onTrigger, onNavigate, onContinue, poseValid, transfer }: {
  transfer?: ChannelTransfer;
  onTrigger: (slotIndex: number, sequenceId: number) => void;
  onNavigate: (slotIndex: number, direction: -1 | 1) => void;
  onContinue: (cardId: string) => void;
  /** 这几台还停在准备时的位置 */
  poseValid: (slot: FaderSlotState, members: readonly number[]) => boolean;
}) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  const windows = usePanelWindows();
  const { faderSlots, setFaderValue, slotForProgramItem, occupiedSlotForSequence, preparedSlotForChannel } = useExecutorSlots();
  const { cards, stop, close, setSpeed } = useExecCards();
  const { isLocked } = useConsoleMode();
  const canRun = usePermissions().can("control.run");
  const manual = useOptionalGoReady();
  const manualGoActive = !!manual && manual.state.phase !== "idle";
  const { currentProject } = useProject();
  const doc = currentProject?.document;
  const problems = useMemberProblems();
  const plc = usePlcSessions();
  const { snapshot } = useHaProjectSync();
  const occupied = useMemo(() => new Set(buildBusyEntries(snapshot.peerHolders, doc?.setup ?? null).map((item) => item.id)), [doc?.setup, snapshot.peerHolders]);
  const availability = useMemo(() => {
    const allowed = (id: number | undefined, options: Parameters<typeof splitMembers>[2]) => {
      const seq = doc?.motion.actionSequences.find((source) => source.id === id);
      if (!doc || !seq || (!hasStaggeredRefs(seq) && resolveMotionLaunchBlock(doc, "sequence", seq.id))) return null;
      const { going, blocked } = splitMembers(sequenceObjectIds(seq), problems, options);
      return {
        going,
        // 离线、报错的已经去掉，剩下还有问题的是未耦合
        canMove: !blocked && plc.keyOf(going) !== null && !plc.isMixedSimulation(going) &&
          going.every(object => !occupied.has(object) && !problems.has(object)),
      };
    };
    return faderSlots.map((slot) => ({
      current: allowed(slot.sequence?.id, {
        safeGroup: slot.runOptions.safeGroup, joined: slot.members, prepared: slot.phase === "ready",
      }),
      next: allowed(slot.nextSequence?.id, {
        safeGroup: slot.queue?.[slot.queuePosition + 1]?.item.runOptions?.safeGroup === true,
      }),
    }));
  }, [doc, faderSlots, occupied, problems, plc]);
  const owners = resolveChannelCardOwners(cards, faderSlots, slotForProgramItem);
  const rows = faderSlots.map((slot, index) => {
    const channel = owners.filter((entry) => entry.slot?.chapterId === slot.chapterId && entry.slot?.index === slot.index);
    const task = channel.find((entry) => entry.slot?.itemKey === slot.itemKey)?.card;
    const controls = channelControls(slot, task, channel.map(entry => entry.card), canRun && !isLocked, transfer);
    const { movingTask } = controls;
    const sequenceId = slot.sequence?.id;
    const { current, next } = availability[index]!;
    const conflicting = channel.length > 1 || (movingTask && movingTask !== task) || (sequenceId !== undefined && (
      occupiedSlotForSequence(sequenceId, slot.itemKey, preparedSlotForChannel(slot)?.itemKey) ||
      cards.some((card) => card !== channel[0]?.card && execCardActionId(card) === sequenceId)
    ));
    return {
      slot, task, controls,
      // 已绑定的任务采用任务卡和热备现有停机规则，独立于新运动的许可及其他主控的在线状态。
      stopTransition: controls.transitionPhase ? transfer?.stop : undefined,
      mayStop: !isLocked && (!!controls.transitionPhase || (!!movingTask?.sequenceHandle && movingTask.sequenceHandle.actionId === movingTask.sequenceId)),
      prepareAllowed: current !== null,
      transitionAllowed: canRun && !isLocked && !!next?.canMove && !conflicting,
      motionAllowed: canRun && !isLocked && !!current?.canMove && !conflicting && (slot.phase !== "ready" ||
          (!!slot.readySessions && !isPreparationStale(slot.readySessions, plc.current) && poseValid(slot, current.going))),
    };
  });
  const current = useRef({ rows, onTrigger, onNavigate, onContinue, stop, close, setSpeed, setFaderValue, manualGoActive });
  const memory = useRef(new Map<string, PickupState>());
  const refresh = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    current.current = { rows, onTrigger, onNavigate, onContinue, stop, close, setSpeed, setFaderValue, manualGoActive };
    refresh.current();
  });
  useEffect(() => {
    const pickup = memory.current;
    pickup.clear();
    if (status.state !== "online") return;
    const active = (focus: ReturnType<typeof readPanelFocus>) =>
      panel.getStatus().state === "online" && !panel.isKeyLocked() && !!focus.document && !focus.editing && !focus.hasModal;
    const held = new Set<string>();
    const goTarget = (focus: ReturnType<typeof readPanelFocus>) => {
      const key = focus.activeElement?.closest("[data-panel-go-target]")?.getAttribute("data-panel-go-target");
      return key ? current.current.rows.find((entry) => entry.slot.itemKey === key) : undefined;
    };
    const clearLights = () => panel.setLights(current.current.manualGoActive ? backlights :
      [...backlights, { control: "Go", rgb: panelLampColor("unavailable") }]);
    const publish = () => {
      const focus = readPanelFocus(windows);
      if (!active(focus)) {
        pickup.clear();
        held.clear();
        clearLights();
        return;
      }
      const now = Date.now();
      const { stopBlocked } = panel.getStatus();
      const lights: PanelLamp[] = [];
      const light = (control: string, state: PanelLampState) => {
        const pressed = held.has(control) && (state === "active" || state === "available");
        lights.push({ control, rgb: panelLampColor(pressed ? "pressed" : state, now) });
      };
      const selected = goTarget(focus);
      let goLight: PanelLampState = "unavailable";
      for (const row of current.current.rows) {
        const feedback = channelFeedback(row, now, stopBlocked);
        if (selected === row && feedback.go) goLight = "active";
        const control = "Fader" + (row.slot.index + 1);
        const binding = row.slot.itemKey + "/" + (row.task?.id ?? "ready");
        if (!feedback.commands.Fader || pickup.get(control)?.binding !== binding) pickup.delete(control);
        for (const key of CHANNEL_BUTTONS) {
          light(key + (row.slot.index + 1), feedback.lights[key]);
        }
      }
      if (!current.current.manualGoActive) light("Go", goLight);
      panel.setLights(lights);
    };
    const input = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.type === "keyup") {
        if (held.delete(detail.control)) publish();
        return;
      }
      const focus = readPanelFocus(windows);
      if (!active(focus) || detail.session !== status.session || detail.consoleId !== status.consoleId) return;
      const { stopBlocked } = panel.getStatus();
      const press = (run: () => void) => {
        held.add(detail.control);
        // 同帧还可能有其它按键，先提交切条或忙碌状态，再处理下一条输入。
        flushSync(run);
        publish();
      };
      if (detail.control === "Go" && detail.type === "keydown") {
        const { manualGoActive, onTrigger } = current.current;
        const row = goTarget(focus);
        const sequence = row?.slot.sequence;
        if (!manualGoActive && row && sequence && channelFeedback(row, Date.now(), stopBlocked).go) {
          press(() => onTrigger(row.slot.index, sequence.id));
        }
        return;
      }
      const match = /^(A|B|C|D|Fader)([1-9]|1[0-2])$/.exec(detail.control);
      if (!match) return;
      const control = match[1] as ChannelControl;
      const index = Number(match[2]) - 1;
      const { rows, onTrigger, onNavigate, onContinue, stop, close, setSpeed, setFaderValue } = current.current;
      const row = rows[index];
      const sequence = row?.slot.sequence;
      if (!sequence || !channelFeedback(row, Date.now(), stopBlocked).commands[control]) return;
      const { slot, task, controls: { action, movingTask } } = row;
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
        if (control === "A" || control === "C") press(() => onNavigate(index, control === "A" ? -1 : 1));
        else if (control === "D" && row.stopTransition) press(row.stopTransition);
        else if (control === "D" && movingTask) press(() => stop(movingTask.id));
        else if (control === "D" && row.controls.endTask && task) press(() => close(task.id));
        else if (control === "B") {
          if (action === "continue" && task) press(() => onContinue(task.id));
          else press(() => onTrigger(index, sequence.id));
        }
      }
    };
    const clear = () => { pickup.clear(); held.clear(); publish(); };
    refresh.current = publish;
    publish();
    // 等待中的呼吸灯和过期的 PLC 遥测不依赖另一次操作来刷新。
    const timer = window.setInterval(publish, 100);
    panel.addEventListener("keydown", input);
    panel.addEventListener("keyup", input);
    panel.addEventListener("faderchange", input);
    panel.addEventListener("contextchange", clear);
    const unsubscribeFocus = subscribePanelFocus(windows, clear);
    return () => {
      refresh.current = () => {};
      pickup.clear();
      clearInterval(timer);
      panel.removeEventListener("keydown", input);
      panel.removeEventListener("keyup", input);
      panel.removeEventListener("faderchange", input);
      panel.removeEventListener("contextchange", clear);
      unsubscribeFocus();
      clearLights();
    };
  }, [status.state, status.consoleId, status.session, windows]);
  return null;
}
