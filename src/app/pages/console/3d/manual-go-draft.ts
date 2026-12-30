import { useSyncExternalStore } from "react";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import type { RotaryApproach } from "@/app/project/rotary-travel";
import type { Viz3DEngine } from "@/app/viz3d";

export type ManualGoDraftTarget = { target: VirtualAxisValues; approach?: RotaryApproach };
type DraftTargets = ReadonlyMap<string, ManualGoDraftTarget>;

const emptyTargets: DraftTargets = new Map();

class ManualGoDraft {
  private targets = emptyTargets;
  private readonly listeners = new Set<() => void>();

  getTargets = () => this.targets;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setTargets(targets: DraftTargets): void {
    if (targets.size === 0 && this.targets.size === 0) return;
    this.targets = targets.size > 0 ? targets : emptyTargets;
    for (const listener of this.listeners) listener();
  }
}

const drafts = new WeakMap<Viz3DEngine, ManualGoDraft>();

const draftOf = (engine: Viz3DEngine): ManualGoDraft => {
  const existing = drafts.get(engine);
  if (existing) return existing;
  const draft = new ManualGoDraft();
  drafts.set(engine, draft);
  return draft;
};

export const setManualGoDraftTargets = (engine: Viz3DEngine, targets: DraftTargets = emptyTargets): void =>
  draftOf(engine).setTargets(targets);

/** 拖动中的目标按项目物体 ID 查找，松手前不会进入 GO 准备。 */
export const useManualGoDraftTargets = (engine: Viz3DEngine): DraftTargets => {
  const draft = draftOf(engine);
  return useSyncExternalStore(draft.subscribe, draft.getTargets, draft.getTargets);
};
