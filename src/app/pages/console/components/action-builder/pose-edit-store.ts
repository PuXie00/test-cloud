import { createContext, useContext, useSyncExternalStore } from "react";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import type { BatchResult, Followers } from "./batch-ops";
import type { StageOrder } from "./stage-points";
import { rulerMoments } from "./timeline/pose-moments";
import { blockObjectIds } from "./timeline/timeline-snap";

/**
 * 动作页改位姿时的状态：正在调哪一组、刚做过什么、试看什么。
 * 不进工程、不进撤销；拖动中变得很勤，所以不放在 ActionBuilder 的大 context 里，用到哪项的组件才重画。
 */

/** 只点了共用块里的几台（预设的一部分、引用里的一下）：先问一起改还是拆开 */
export type SharedPick = { blockId: string; objectIds: number[]; startMs: number; endMs: number; label: string };
/** 拆开、或打开被引用的动作以后，接着选中的人和时刻 */
type PendingPick = { sequenceId: number; objectIds: number[]; startMs: number; endMs: number };

/** 一处改动：换到别的模型、别的时刻可以照样再做一遍 */
export type BatchOp = {
  label: string;
  /** 至少几台才做得成，如排先后要三台；"never" 是换个地方就没有意义 */
  least?: number | "never";
  /** 连着几次同样的加减，合成一个数来写 */
  sum?: { id: string; amount: number; label: (amount: number) => string };
  run: (sequence: ActionSequenceConfig, blockIds: readonly string[]) => BatchResult;
};
/** before 是做之前的块：撤销退回到那时，这一处和后面的都不算 */
export type DoneOp = BatchOp & { before: ActionSequenceConfig["blocks"] };

/** 改过的一批：人和时刻 */
export type EditedBatch = { sequenceId: number; objectIds: number[]; blockIds: string[] };
export type StageView = "top" | "front" | "side";

export type PoseEditState = {
  /** 挪时间时后面的跟着挪 */
  followers: boolean;
  /** 小图看哪面 */
  stageView: StageView;
  /** 正在调的一组：3D 里其余的变淡、点不中 */
  focusIds: readonly number[] | null;
  shared: SharedPick | null;
  pending: PendingPick | null;
  /** 最近排的先后：在小图上画出方向，接着拖 */
  order: { key: string; order: StageOrder } | null;
  /** 隔一个：从哪批里挑、挑到第几种、挑成了哪几台 */
  alternate: { base: number[]; step: number; result: string } | null;
  /** 在一批上做过的改动；repeated 是已经照样做过的几批 */
  recent: { batch: EditedBatch; ops: DoneOp[]; repeated: string[] } | null;
  /** 改过的几批，后改的在后面；backAt 是“刚才改的”退到了第几批，再改就从头数 */
  edited: { batches: EditedBatch[]; backAt: number | null };
  /** 3D 里看已保存的那版 */
  comparing: boolean;
  /** 拖小图、指着造型还没定下来：只有小图和 3D 跟着动 */
  trial: ReadonlyMap<number, VirtualAxisValues> | null;
};

const EDITED_LIMIT = 12;

export const EMPTY_POSE_EDIT: PoseEditState = {
  followers: false, stageView: "top", focusIds: null, shared: null, pending: null, order: null, alternate: null,
  recent: null, edited: { batches: [], backAt: null }, comparing: false, trial: null,
};

export type PoseEditStore = {
  /** 右侧当前页签的第一行：选中以后直接敲数字，就从这里开始填 */
  quickEdit: { current: (() => boolean) | null };
  get: () => PoseEditState;
  set: (patch: Partial<PoseEditState>) => void;
  subscribe: (listener: () => void) => () => void;
};

export const createPoseEditStore = (): PoseEditStore => {
  let state = EMPTY_POSE_EDIT;
  const listeners = new Set<() => void>();
  return {
    quickEdit: { current: null },
    get: () => state,
    set: (patch) => {
      const changed = (Object.keys(patch) as (keyof PoseEditState)[]).some((key) => patch[key] !== state[key]);
      if (!changed) return;
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** 每个动作编辑器一份；没包着时（单独渲染的组件）用这份公用的 */
export const PoseEditStoreContext = createContext<PoseEditStore>(createPoseEditStore());
export const usePoseEditStore = (): PoseEditStore => useContext(PoseEditStoreContext);
export const usePoseEdit = <T>(select: (state: PoseEditState) => T): T => {
  const store = usePoseEditStore();
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
};

/**
 * “后面跟着挪”带上谁：点格子选的一组，只带这组后面的；在标尺上选了整个时刻，所有模型后面的和标记一起。
 * 动作里只有这一组时，两样是一回事。
 */
export const followersFor = (
  { followers, focusIds }: Pick<PoseEditState, "followers" | "focusIds">,
  sequence: Pick<ActionSequenceConfig, "blocks" | "markers">,
  blockIds: readonly string[],
): Followers => {
  if (!followers) return "none";
  const selected = new Set(blockIds);
  const wholeMoment = rulerMoments(sequence).some(
    (moment) => moment.blocks.every((block) => selected.has(block.id)),
  );
  const grouped =
    focusIds !== null &&
    sequence.blocks.some((block) => blockObjectIds(block).some((id) => !focusIds.includes(id)));
  return wholeMoment && !grouped ? "all" : "own";
};

/** 一批块的键：和先后无关 */
export const batchKey = (blockIds: readonly string[]): string => [...blockIds].sort().join("|");

/** 改了一批：记进“刚才改的”，这处改动留着照样再做 */
export const rememberEdit = (
  state: PoseEditState,
  batch: EditedBatch,
  op?: DoneOp,
): Pick<PoseEditState, "edited" | "recent"> => {
  const key = batchKey(batch.blockIds);
  const same = (item: EditedBatch) => item.sequenceId === batch.sequenceId && batchKey(item.blockIds) === key;
  const { recent } = state;
  return {
    edited: { batches: [...state.edited.batches.filter((item) => !same(item)), batch].slice(-EDITED_LIMIT), backAt: null },
    recent: !op ? recent
      : recent && same(recent.batch) ? { ...recent, ops: [...recent.ops, op] }
      : { batch, ops: [op], repeated: [] },
  };
};

/** 撤销退回到某一步之前：那一处和后面的都不算。没退到时原样返回 */
export const forgetUndone = (
  recent: PoseEditState["recent"],
  blocks: ActionSequenceConfig["blocks"] | undefined,
): PoseEditState["recent"] => {
  const at = recent ? recent.ops.findIndex((op) => op.before === blocks) : -1;
  if (!recent || at < 0) return recent;
  return at === 0 ? null : { ...recent, ops: recent.ops.slice(0, at) };
};

/** 现在这批能照样再做的改动：同一批里的几台、刚改过或已经照做过的一批都不提，几台不够做的不列 */
export const repeatableOps = (
  { recent, edited }: Pick<PoseEditState, "recent" | "edited">,
  blockIds: readonly string[],
  objectCount: number,
): DoneOp[] => {
  if (!recent || blockIds.length === 0) return [];
  const key = batchKey(blockIds);
  if (recent.repeated.includes(key) || blockIds.some((id) => recent.batch.blockIds.includes(id))) return [];
  if (edited.batches.some((batch) => batchKey(batch.blockIds) === key)) return [];
  return recent.ops.filter(({ least = 1 }) => least !== "never" && objectCount >= least);
};

/** “刚才改的”回到哪一批：接着按接着往前退；块已经没了的跳过 */
export const previousEdited = (
  edited: PoseEditState["edited"],
  sequenceId: number | undefined,
  blockIds: readonly string[],
  exists: (blockId: string) => boolean,
): { batch: EditedBatch; at: number } | null => {
  const key = batchKey(blockIds);
  for (let at = (edited.backAt ?? edited.batches.length) - 1; at >= 0; at -= 1) {
    const batch = edited.batches[at]!;
    if (batch.sequenceId !== sequenceId || batchKey(batch.blockIds) === key) continue;
    if (batch.blockIds.every(exists)) return { batch, at };
  }
  return null;
};

/** 几处改动写成一句：连着的同样加减合成一个数，加加减减抵消了的不写 */
export const opsLabel = (ops: readonly BatchOp[]): string => {
  const parts: { id?: string; amount: number; label: (amount: number) => string }[] = [];
  for (const { label, sum } of ops) {
    const last = parts.at(-1);
    if (sum && last?.id === sum.id) last.amount += sum.amount;
    else parts.push(sum ? { ...sum } : { amount: 1, label: () => label });
  }
  return parts
    .map((part) => ({ ...part, amount: Math.round(part.amount * 10) / 10 }))
    .filter((part) => part.amount !== 0)
    .map((part) => part.label(part.amount))
    .join("、");
};
