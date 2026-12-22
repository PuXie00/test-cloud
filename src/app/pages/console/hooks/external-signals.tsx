import { createContext, useContext, useLayoutEffect, type MutableRefObject } from "react";
import type { ExternalSignalRule, SignalExecutionResult, SignalTarget, SignalTrigger } from "@shared/external-signals";
import { allocateSetupEntityIds } from "./setup-entity-id";

export type SignalTargetOption = {
  target: SignalTarget;
  program: string;
  chapter: string;
  channel: string;
  order: number;
  name: string;
  state: "已准备" | "未准备" | "运行中" | "章节未加载" | "非当前项" | "待修复" | "忙碌";
};

export const sameSignalTarget = (a: SignalTarget, b: SignalTarget) =>
  a.programId === b.programId && a.chapterId === b.chapterId &&
  a.entryId === b.entryId && a.sequenceId === b.sequenceId;

export function allocateSignalRuleId(rules: readonly { ruleId: number }[]): number {
  return allocateSetupEntityIds(rules.map(rule => rule.ruleId), 1)[0];
}

export type SignalsState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  rules: ExternalSignalRule[];
  targets: SignalTargetOption[];
  canEdit: boolean;
  status: "idle" | "syncing" | "synced" | "offline" | "error";
  error: string;
  last: Record<number, SignalExecutionResult & { timestamp: number }>;
  apply: (rules: ExternalSignalRule[]) => string | null;
  retry: () => void;
};

export const SignalsContext = createContext<SignalsState>({
  open: false, setOpen: () => {}, rules: [], targets: [], canEdit: false,
  status: "idle", error: "", last: {}, apply: () => "未打开工程", retry: () => {},
});
export const useExternalSignals = () => useContext(SignalsContext);

export type SignalExecutor = (target: SignalTarget, event: SignalTrigger) => Promise<SignalExecutionResult>;
export const SignalExecutorContext = createContext<MutableRefObject<SignalExecutor | null> | null>(null);

/** 只有挂载中的控制页可以立即执行。离开时注销，绝不缓存命中等待执行器出现。 */
export function useSignalExecutor(handler: SignalExecutor) {
  const executor = useContext(SignalExecutorContext);
  useLayoutEffect(() => {
    if (!executor) return;
    executor.current = handler;
    return () => {
      if (executor.current === handler) executor.current = null;
    };
  }, [executor, handler]);
}
