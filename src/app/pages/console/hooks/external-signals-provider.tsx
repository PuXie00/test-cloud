import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isExternalSignalRule, type ExternalSignalRule, type SignalTarget } from "@shared/external-signals";
import { usePermissions } from "@/app/auth/permissions";
import { useAuth } from "@/app/auth/use-auth";
import { useHaState } from "@/app/hot-standby/ha-state-provider";
import type { ProjectMotion } from "@/app/project/project-document-types";
import { useProject } from "@/app/project/use-project";
import { useConsoleLogin } from "../components/login-overlay/console-login-context";
import { useConsoleMode } from "./use-console-mode";
import { useProgram } from "./use-program";
import { useExecutorSlots, type FaderSlotState } from "./use-executor-slots";
import { executionGeneration } from "./all-stop-generation";
import { usePlcSessions } from "./plc-runtime-provider";
import { isPreparationStale, type DeviceSessions } from "./plc-sessions";
import {
  SignalExecutorContext, SignalsContext, sameSignalTarget, type SignalExecutor, type SignalTargetOption,
} from "./external-signals";
import { useSignalSync } from "./use-signal-sync";

const noRules: ExternalSignalRule[] = [];

function programTargets(motion?: ProjectMotion): SignalTargetOption[] {
  if (!motion) return [];
  const sequences = new Map(motion.actionSequences.map(sequence => [sequence.id, sequence.name]));
  return motion.programs.flatMap(program => program.chapters.flatMap(chapter => {
    const positions = new Map<number, number>();
    return chapter.items.map(({ entryId, refId, channelIndex }): SignalTargetOption => {
      const order = (positions.get(channelIndex) ?? 0) + 1;
      positions.set(channelIndex, order);
      return {
        target: { programId: program.id, chapterId: chapter.id, entryId, sequenceId: refId },
        program: program.name, chapter: chapter.name, channel: `F${channelIndex + 1}`, order,
        name: sequences.get(refId) ?? `缺失动作 #${refId}`,
        state: sequences.has(refId) ? "章节未加载" : "待修复",
      };
    });
  }));
}

function validBinding(options: SignalTargetOption[], target: SignalTarget) {
  return options.some(option => option.state !== "待修复" && sameSignalTarget(option.target, target));
}

function slotState(target: SignalTarget, slots: FaderSlotState[], plc: DeviceSessions): SignalTargetOption["state"] {
  const slot = slots.find(item => item.chapterId === target.chapterId &&
    item.entryId === target.entryId && item.sequence?.id === target.sequenceId);
  if (!slot) return "非当前项";
  if (slot.isBusy) return "忙碌";
  if (slot.phase === "running") return "运行中";
  // 带上的里面有一台能走就能触发；没有主控确认的准备不能由外部信号启动
  const startable = slot.members?.some(id => plc.keyOf([id]) !== null) && !!slot.readySessions &&
    !isPreparationStale(slot.readySessions, plc.current);
  return slot.phase === "ready" && startable && slot.readyConfirmation?.stopGeneration === executionGeneration()
    ? "已准备" : "未准备";
}

export function ExternalSignalsProvider({ children }: { children: ReactNode }) {
  const { currentProject, controllerOpen, runTrackedDocumentUpdate } = useProject();
  const { program, currentChapterId } = useProgram();
  const { faderSlots } = useExecutorSlots();
  const plc = usePlcSessions();
  const { isAuthenticated, user } = useAuth();
  const { switchUserOpen } = useConsoleLogin();
  const { isLocked, mode } = useConsoleMode();
  const { can } = usePermissions();
  const ha = useHaState();
  const standby = !!ha?.enabled && ha.role === "standby";
  const localOwner = !standby && (!window.haAPI || !!ha);
  const [open, setOpen] = useState(false);
  const executor = useRef<SignalExecutor | null>(null);
  const document = currentProject?.document;
  const projectId = document?.meta.id;
  const rules = document?.rules.externalSignals ?? noRules;
  const accessible = isAuthenticated && !isLocked && !switchUserOpen;
  const canEdit = !!projectId && accessible && mode === "rehearsal" && can("build.rules") && localOwner;
  const blocked = !accessible ? "控台已锁定或未登录" : !can("control.run") ? "没有运行权限" :
    standby ? "备机不执行外部触发" : ha?.deviceGate ?? "";
  useLayoutEffect(() => { setOpen(false); }, [projectId, user?.id, accessible, canEdit]);

  const options = useMemo(() => programTargets(document?.motion), [document?.motion]);
  const targets = useMemo(() => !open ? options : options.map(option =>
    option.state === "待修复" || option.target.programId !== program.id || option.target.chapterId !== currentChapterId
      ? option
      : { ...option, state: slotState(option.target, faderSlots, plc) }
  ), [options, open, program.id, currentChapterId, faderSlots, plc]);

  // 绑定失效即停用。推子、准备状态、动作改名等变化不重置 C++ 的边沿判断。
  const invalid = useMemo(() => rules.filter(rule => rule.enabled && !validBinding(options, rule.target))
    .map(rule => rule.ruleId).join(","), [options, rules]);
  const batch = useMemo(() => {
    if (!projectId || !localOwner) return null;
    const disabled = new Set(invalid.split(",").map(Number));
    return { projectId, controllerOpen, rules: rules.map(rule => disabled.has(rule.ruleId) ? { ...rule, enabled: false } : rule) };
  }, [projectId, controllerOpen, rules, invalid, localOwner]);
  const sync = useSignalSync(batch, executor, blocked);

  function apply(next: ExternalSignalRule[]): string | null {
    if (!canEdit) return "当前不可编辑外部信号";
    if (!next.every(isExternalSignalRule) || new Set(next.map(rule => rule.ruleId)).size !== next.length) {
      return "请检查规则编号、信号条件和节目动作";
    }
    const result = runTrackedDocumentUpdate("外部信号配置", doc => {
      if (doc.meta.id !== projectId) throw new Error("工程已切换");
      const bindings = programTargets(doc.motion);
      const missing = next.find(rule => rule.enabled && !validBinding(bindings, rule.target));
      if (missing) throw new Error(`规则 ${missing.ruleId} 的节目动作已失效`);
      return { ...doc, rules: { ...doc.rules, externalSignals: next } };
    }, "project-command");
    return result.ok ? null : result.reason;
  }

  return (
    <SignalExecutorContext.Provider value={executor}>
      <SignalsContext.Provider value={{ open: accessible && open, setOpen, rules, targets, canEdit, apply, ...sync }}>
        {children}
      </SignalsContext.Provider>
    </SignalExecutorContext.Provider>
  );
}
