import { createContext, useContext, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { isCppAckOk } from "@shared/csocket/ack";
import type { SafetyGroupConfig } from "@/app/project/project-document-types";
import { sameIdList } from "../3d/viz3d-selection-sync";

export const nextSafetyGroupId = (
  groups: readonly SafetyGroupConfig[],
  reservedIds: readonly number[],
): number => {
  const used = new Set([...groups.map(group => group.groupId), ...reservedIds]);
  let id = 1;
  while (used.has(id)) id++;
  return id;
};

type SyncState = { pendingIds: number[]; failedIds: number[] };
const EMPTY: SyncState = { pendingIds: [], failedIds: [] };
const emptySnapshot = () => EMPTY;
const noop = () => {};
const noSubscription = () => noop;

// 重开后按当前工程内容手动重试。未保存的新建组可能已不存在，不能把它当作删除指令。
const readUnconfirmed = (key: string, groups: ReadonlyMap<number, SafetyGroupConfig>): Set<number> => {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(entries)) {
      return new Set(entries
        .filter(item => Number.isSafeInteger(item?.id) && item.id > 0 && (groups.has(item.id) || item.deleting === true))
        .map(item => item.id));
    }
  } catch {
    // 存储不可用时仍可在当前工程会话中重试。
  }
  return new Set();
};

/** 每个工程共用一个下发队列，独立于安全组列表、弹窗是否挂载。 */
export class SafetyGroupWriter {
  private readonly key: string;
  private readonly listeners = new Set<() => void>();
  private groups?: Map<number, SafetyGroupConfig>;
  private readonly jobs = new Map<number, Promise<void>>();
  private readonly creating = new Map<number, Promise<boolean>>();
  private failed = new Set<number>();
  private snapshot: SyncState = EMPTY;

  constructor(readonly projectId: string) {
    this.key = `console.safetyGroup.pending.${projectId}`;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private publish() {
    const failedIds = [...this.failed];
    const pendingIds = [...this.jobs.keys(), ...failedIds];
    this.snapshot = { pendingIds, failedIds };
    try {
      if (pendingIds.length) {
        const entries = pendingIds.map(id => ({ id, deleting: !this.groups?.has(id) }));
        localStorage.setItem(this.key, JSON.stringify(entries));
      } else localStorage.removeItem(this.key);
    } catch {
      // 不影响发送和当前会话的失败状态。
    }
    this.listeners.forEach(listener => listener());
  }

  // 切工程、重开同一工程时让尚未执行的任务和旧应答失效。
  reset = () => {
    this.groups = undefined;
    this.creating.clear();
    this.jobs.clear();
  };

  waitForModels(batch: { creating: number[]; ready: Promise<boolean> } | undefined) {
    if (!batch?.creating.length) return;
    for (const id of batch.creating) this.creating.set(id, batch.ready);
    void batch.ready.then(() => {
      for (const id of batch.creating) {
        if (this.creating.get(id) === batch.ready) this.creating.delete(id);
      }
    });
  }

  observe(groups: readonly SafetyGroupConfig[]) {
    const previous = this.groups;
    this.groups = new Map(groups.map(group => [group.groupId, group]));
    if (!previous) {
      this.failed = readUnconfirmed(this.key, this.groups);
      if (this.failed.size || this.snapshot.pendingIds.length) this.publish();
      return;
    }
    for (const group of groups) {
      const before = previous.get(group.groupId);
      if (before === group) continue;
      if (!before || before.enable !== group.enable || !sameIdList(before.modelList, group.modelList)) {
        this.enqueue(group.groupId);
      }
    }
    for (const id of previous.keys()) {
      if (!this.groups.has(id)) this.enqueue(id);
    }
  }

  retry = (id: number) => {
    if (this.groups && this.failed.has(id)) this.enqueue(id);
  };

  private enqueue(groupId: number) {
    const prior = this.jobs.get(groupId);
    const group = this.groups?.get(groupId);
    const waits = group?.modelList.flatMap(id => this.creating.get(id) ?? []) ?? [];
    this.failed.delete(groupId);
    // 同组串行写。等待期间又有修改，只下发最新配置，过期应答不能清除新任务。
    const job: Promise<void> = Promise.all([prior, ...waits]).then(async results => {
      if (this.jobs.get(groupId) !== job) return;
      let ok = false;
      try {
        if (!results.includes(false) && (!group || group.modelList.length > 0)) {
          const item = group
            ? { groupId, enable: group.enable, modelList: group.modelList }
            : { groupId, enable: 0, modelList: [] };
          ok = isCppAckOk(await window.csocketApi.writeSafetyGroupPlc([item]));
        }
      } catch (error) {
        console.error("[csocket] writeSafetyGroupPlc", error);
      }
      if (this.jobs.get(groupId) !== job) return;
      this.jobs.delete(groupId);
      if (!ok) {
        this.failed.add(groupId);
        const label = group ? `安全组「${group.name}」` : `删除安全组 #${groupId}`;
        toast.error(`${label}下发失败，请在安全组列表重试`);
      }
      this.publish();
    });
    this.jobs.set(groupId, job);
    this.publish();
  }
}

export const SafetyGroupSyncContext = createContext<SafetyGroupWriter | null>(null);

export const useSafetyGroupSync = (projectId: string | undefined) => {
  const context = useContext(SafetyGroupSyncContext);
  const writer = context?.projectId === projectId ? context : null;
  const status = useSyncExternalStore(writer?.subscribe ?? noSubscription, writer?.getSnapshot ?? emptySnapshot);
  return { ...status, retry: writer?.retry ?? noop };
};
