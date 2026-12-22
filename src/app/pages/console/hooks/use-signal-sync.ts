import { useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import type { ExternalSignalRule, SignalExecutionResult, SignalRule, SignalTrigger } from "@shared/external-signals";
import { areSemanticallyEqual } from "@/app/project/project-configuration-history";
import { executionGeneration, onAllStop } from "./all-stop-generation";
import type { SignalExecutor, SignalsState } from "./external-signals";
import { toOpenProjectCppAck } from "./project-verify";

type SyncState = Pick<SignalsState, "status" | "error">;
type SignalBatch = {
  projectId: string;
  controllerOpen: Promise<unknown> | null;
  rules: ExternalSignalRule[];
};
type SignalRequest = SignalBatch & { source: "open" | "write" };

/** 打开工程的 data 还包含 PLC 校验结果，只有当前工程的唯一规则批次可以接收命中。 */
function openedRuleSetId(raw: unknown, projectId: string): string {
  const ack = toOpenProjectCppAck(raw);
  if (!ack?.success || !Array.isArray(ack.data)) return "";
  const batches = ack.data.filter((item): item is Record<string, unknown> =>
    !!item && typeof item === "object" && "ruleSetId" in item);
  if (batches.length !== 1 || batches[0].projectId !== projectId) return "";
  const { ruleSetId } = batches[0];
  return typeof ruleSetId === "string" && ruleSetId.trim() ? ruleSetId : "";
}

function wireRule(rule: ExternalSignalRule): SignalRule {
  const { type, condition, enabled, ruleId } = rule;
  return { type, condition, enabled, ruleId } as SignalRule;
}

/** 一次同步的生命周期覆盖发送、ACK 和命中。连接或配置变化时立即注销旧批次。 */
export function useSignalSync(
  batch: SignalBatch | null,
  executor: MutableRefObject<SignalExecutor | null>,
  blocked: string,
) {
  const [sync, setSync] = useState<SyncState>({ status: "idle", error: "" });
  const [last, setLast] = useState<SignalsState["last"]>({});
  const [request, setRequest] = useState<SignalRequest | null>(null);
  const active = !!batch;
  const pending = useRef(Promise.resolve());
  const blockReason = useRef(blocked);
  useLayoutEffect(() => { blockReason.current = blocked; }, [blocked]);
  // C++ 随 CONFIG|Pro|open 读取工程。首读只建立对照，后续实际变更才全量写入，包括删空。
  useLayoutEffect(() => {
    setRequest(previous => {
      // 失去主机身份时注销监听。接管同一工程必须换批次，不能再用打开时的旧回执。
      if (!batch) return previous?.rules.length ? { ...previous, source: "write" } : previous;
      if (!previous || previous.projectId !== batch.projectId || previous.controllerOpen !== batch.controllerOpen) {
        return { ...batch, source: "open" };
      }
      if (areSemanticallyEqual(previous.rules, batch.rules)) return previous;
      return { ...batch, source: "write" };
    });
  }, [batch]);
  useLayoutEffect(() => { setLast({}); }, [request]);

  useLayoutEffect(() => {
    const api = window.csocketApi;
    if (!active || !request || (!request.rules.length && request.source === "open")) {
      setSync({ status: "idle", error: "" });
      return;
    }
    if (!api?.onSignalTrigger || !api.onSignalConnection || !api.getSignalConnected) {
      setSync({ status: "offline", error: "" });
      return;
    }
    const { rules, projectId, controllerOpen } = request;
    let readFromProject = request.source === "open";
    const enabled = new Map(rules.filter(rule => rule.enabled).map(rule => [rule.ruleId, rule]));
    let disposed = false;
    let connected: boolean | undefined;
    let requested = "";
    let acknowledged = "";
    const seen = new Set<string>();
    const latest = new Map<number, string>();

    function synchronize() {
      acknowledged = "";
      seen.clear();
      latest.clear();
      requested = "";
      if (!connected) {
        setSync({ status: "offline", error: "" });
        return;
      }
      if (readFromProject) {
        setSync({ status: "idle", error: "" });
        void controllerOpen?.then(ack => {
          if (disposed || !connected || !readFromProject) return;
          acknowledged = openedRuleSetId(ack, projectId);
          if (acknowledged) setSync({ status: "synced", error: "" });
        }, () => { /* 打开工程失败由工程入口处理，未确认批次不接受命中。 */ });
        return;
      }
      const ruleSetId = crypto.randomUUID();
      requested = ruleSetId;
      const current = () => !disposed && requested === ruleSetId;
      setSync({ status: "syncing", error: "" });
      pending.current = pending.current.then(async () => {
        if (!current()) return;
        try {
          const ack = await api.setSignalRules({ ruleSetId, rules: rules.map(wireRule) });
          if (!current()) return;
          if (ack.success !== true || ack.data?.length !== 1 || ack.data[0]?.ruleSetId !== ruleSetId) {
            setSync({ status: "error", error: ack.message || "C++ 未确认本批规则" });
            return;
          }
          // 清空成功后回到无配置状态，后续重连和总停无需重复清空。
          if (!rules.length) {
            setRequest(previous => previous && previous === request ? { ...previous, source: "open" } : previous);
            return;
          }
          acknowledged = ruleSetId;
          setSync({ status: "synced", error: "" });
        } catch (cause) {
          if (current()) setSync({ status: "error", error: cause instanceof Error ? cause.message : "同步失败" });
        }
      });
    }

    async function hit(event: SignalTrigger) {
      if (disposed || !acknowledged || acknowledged !== event.ruleSetId ||
          event.projectId !== projectId || seen.has(event.messageId)) return;
      const rule = enabled.get(event.ruleId);
      if (!rule) return;
      seen.add(event.messageId);
      latest.set(rule.ruleId, event.messageId);
      const reason = blockReason.current || (executionGeneration() === null ? "总停止中" : "");
      let result: SignalExecutionResult;
      try {
        result = reason || !executor.current
          ? { status: "skipped", reason: reason || "控制页未加载" }
          : await executor.current(rule.target, event);
      } catch (cause) {
        result = { status: "failed", reason: cause instanceof Error ? cause.message : "动作下发失败" };
      }
      if (disposed || acknowledged !== event.ruleSetId || latest.get(rule.ruleId) !== event.messageId) return;
      setLast(previous => ({ ...previous, [rule.ruleId]: { ...result, timestamp: event.timestamp } }));
    }

    const connection = (online: boolean) => {
      if (disposed || connected === online) return;
      if (!online && connected) readFromProject = false;
      connected = online;
      synchronize();
    };
    setSync({ status: readFromProject ? "idle" : "syncing", error: "" });
    const offHit = api.onSignalTrigger(hit);
    const offConnection = api.onSignalConnection(connection);
    const offStop = onAllStop(() => {
      if (!connected || (!acknowledged && !requested)) return;
      readFromProject = false;
      synchronize();
    });
    void api.getSignalConnected().catch(() => false).then(online => {
      if (connected === undefined) connection(online);
    });
    return () => {
      disposed = true;
      offHit();
      offConnection();
      offStop();
    };
  }, [active, request, executor]);

  const retry = () => setRequest(previous => previous && (previous.rules.length || previous.source === "write")
    ? { ...previous, source: "write" } : previous);
  return { ...sync, last, retry };
}
