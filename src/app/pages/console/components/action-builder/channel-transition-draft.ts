import type { PermissionId } from "@shared/auth/permissions";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { SequenceValidationContext } from "@/app/project/action-sequence/validate-sequence";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { departsSeparately, isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import { areSemanticallyEqual } from "@/app/project/project-configuration-history";
import { planChannelTransition, type ChannelTransitionPlan } from "./channel-transition-plan";
import { uniformDurationWrites } from "./right-panel/segment-retime";
import {
  insertSequenceRef, type SegmentRetimeWrite, type SequenceEditOptions, type SequenceRefInsertResult,
} from "./sequence-ops";
import { VIRTUAL_AXIS_IDS, type ControlledObject, type ProgramNode } from "./timeline/timeline-data";

type ChannelKey = { programId: string; chapterId: string; channelIndex: number };
type ObjectOf = (objectId: number) => ControlledObject | undefined;
type ChannelEntry = { entryId: string; source: ActionSequenceConfig; reverse: boolean };
type Interval = ChannelTransitionPlan & {
  config?: ChannelTransitionConfig;
  /** 后一条是单帧：从设备现在的位置起步，没有过渡可编排。以前存的 config 不起作用，原样留着 */
  toSingleFrame?: boolean;
};

export type ChannelTransitionDraft = ChannelKey & {
  chapterName: string;
  /**
   * 序列库里双选的两条：当作只有一段的通道过渡来编辑，最后生成为新序列。
   * 不属于任何节目通道，上面的通道键只是占位。
   */
  pair?: { firstName: string; secondName: string };
  entries: ChannelEntry[];
  saved: ChannelTransitionConfig[];
  intervals: Interval[];
  index: number;
  objectId?: number;
};

type PlanSource = Pick<ChannelTransitionDraft, "entries" | "pair">;

/** 节目通道的过渡属于节目编排；双选生成的是新动作序列，按编辑动作序列的权限。 */
export const transitionEditPermission = (channel: ChannelTransitionDraft | null | undefined): PermissionId =>
  channel && !channel.pair ? "program.edit" : "action.edit";

export function channelInputs(
  { programId, chapterId, channelIndex }: ChannelKey,
  motion: { programs: ProgramNode[]; sequences: ActionSequenceConfig[] },
) {
  const chapter = motion.programs.find((node) => node.id === programId)?.children
    ?.find((node) => node.id === chapterId && node.type === "chapter");
  if (!chapter) return null;
  const sources = new Map(motion.sequences.map((source) => [source.id, source]));
  const entries: ChannelEntry[] = [];
  for (const node of chapter.children ?? []) {
    if (node.type !== "sequence" || node.channelIndex !== channelIndex) continue;
    const source = sources.get(Number(node.id));
    if (!source) return null;
    entries.push({ entryId: node.entryId, source, reverse: Boolean(node.runOptions?.reverse) });
  }
  const saved = chapter.channelTransitions?.filter((item) => item.channelIndex === channelIndex) ?? [];
  return { chapter, entries, saved };
}

// 每对相邻条目独立展开。若 A、C 有同一物体而 B 没有，不能让 A 的终点越过 B 连到 C。
function planInterval(
  { entries, pair }: PlanSource, index: number, objectOf: ObjectOf,
  config?: ChannelTransitionConfig, validation?: SequenceValidationContext,
): Interval {
  const from = entries[index]!;
  const to = entries[index + 1]!;
  if ((!pair && isSingleFrame(to.source)) || (pair && (departsSeparately(to.source) || hasStaggeredRefs(to.source)))) {
    return {
      durationMs: 0, objects: [], onlyTo: [], issues: [], config, toSingleFrame: true,
      sequence: { id: -1, name: "通道过渡", trajectoryMode: true, blocks: [], segments: [] },
    };
  }
  return {
    ...planChannelTransition({
      from: from.source, to: to.source, fromReverse: from.reverse, toReverse: to.reverse,
      objectOf, config, validation, literalRotation: Boolean(pair),
    }),
    config,
  };
}

export function createChannelTransitionDraft(
  key: ChannelKey, { entries, saved, chapter }: NonNullable<ReturnType<typeof channelInputs>>,
  objectOf: ObjectOf,
): ChannelTransitionDraft {
  const byFrom = new Map(saved.map((item) => [item.fromEntryId, item]));
  const intervals = entries.slice(1).map((entry, index) => {
    const config = byFrom.get(entries[index]!.entryId);
    return planInterval({ entries }, index, objectOf, config?.toEntryId === entry.entryId ? config : undefined);
  });
  return selectChannelInterval({ ...key, chapterName: chapter.name, entries, saved, intervals, index: 0 }, 0);
}

/** 序列库双选的两条：与通道过渡同一套规划、编辑和校验，只有一段。 */
export function createPairTransitionDraft(
  first: ActionSequenceConfig, second: ActionSequenceConfig, objectOf: ObjectOf,
): ChannelTransitionDraft {
  const entries: ChannelEntry[] = [
    { entryId: "pair-from", source: first, reverse: false },
    { entryId: "pair-to", source: second, reverse: false },
  ];
  const pair = { firstName: first.name, secondName: second.name };
  return selectChannelInterval({
    programId: "", chapterId: "", channelIndex: 0, chapterName: "", pair, entries, saved: [],
    intervals: [planInterval({ entries, pair }, 0, objectOf)], index: 0,
  }, 0);
}

/** 所选一段按默认规则（不带自定义）的规划，与「恢复默认」一致 */
export function defaultChannelInterval(
  channel: PlanSource & Pick<ChannelTransitionDraft, "index">, objectOf: ObjectOf,
): Interval {
  return planInterval(channel, channel.index, objectOf);
}

/**
 * 双选生成的新序列：引用前一条，按编辑好的时长和曲线过渡，再引用后一条，与预览一致。
 * base 是分配好编号的空序列。
 */
export function composePairTransition(
  channel: ChannelTransitionDraft, base: ActionSequenceConfig, objectOf: ObjectOf, options?: SequenceEditOptions,
): SequenceRefInsertResult {
  const [first, second] = channel.entries;
  const interval = channel.intervals[0]!;
  const head = insertSequenceRef(base, { source: first!.source, atMs: 0, objectOf }, options);
  if (!head.ok) return head;
  // 错峰动作末次出发后还有行程，后一条不能在末次出发时就接走。
  const planned = hasStaggeredRefs(head.sequence) ? options?.estimateRefs?.(head.sequence) : undefined;
  const ref = (planned ?? head.sequence).blocks.find((block) => block.id === head.blockId);
  return insertSequenceRef(head.sequence, {
    source: second!.source,
    atMs: ref?.kind === "sequence-ref" ? ref.atMs + ref.durationMs : 0,
    objectOf,
    transition: {
      durationMs: interval.durationMs,
      profilesByObject: new Map(interval.objects.map(({ objectId, profiles }) => [objectId, profiles])),
    },
  }, options);
}

export function selectChannelInterval(channel: ChannelTransitionDraft, index: number, objectId?: number) {
  const { objects } = channel.intervals[index]!;
  const focus = objects.find((item) => item.objectId === objectId)
    ?? objects.find(({ from, to }) => VIRTUAL_AXIS_IDS.some((axis) => from[axis] !== to[axis]))
    ?? objects[0];
  return { ...channel, index, objectId: focus?.objectId };
}

/** 一对条目只有一个总时长，改一行时，其他行也按原有的统一时长规则调整曲线。 */
export function channelDurationWrites(
  sequence: ActionSequenceConfig, writes: readonly SegmentRetimeWrite[], objectOf: ObjectOf,
) {
  const nextMs = writes[0]?.durationMs;
  if (!nextMs) return writes;
  const { segments } = resolveActionSequence(sequence);
  return [
    ...writes,
    ...uniformDurationWrites(segments, objectOf, nextMs).filter((row) =>
      !writes.some((write) => row.objectId === write.objectId && row.axis === write.axis)),
  ];
}

/** 只保存时长与曲线，不把端点位姿或临时序列写进工程。 */
export function editChannelInterval(channel: ChannelTransitionDraft, sequence: ActionSequenceConfig) {
  const { entries, index, channelIndex } = channel;
  const interval = channel.intervals[index]!;
  const { segments, totalMs: durationMs } = resolveActionSequence(sequence);
  const profilesByObject: ChannelTransitionConfig["profilesByObject"] = {};
  const objects = interval.objects.map((item) => {
    const segment = segments.find((row) => row.objectId === item.objectId);
    const profiles = { ...(segment?.settings.profiles ?? item.profiles) };
    for (const axis of VIRTUAL_AXIS_IDS) {
      if (item.from[axis] === item.to[axis]) profiles[axis] = { kind: "idle" };
    }
    profilesByObject[item.objectId] = profiles;
    return { ...item, profiles };
  });
  const config = {
    channelIndex, fromEntryId: entries[index]!.entryId, toEntryId: entries[index + 1]!.entryId,
    durationMs, profilesByObject,
  };
  const intervals = channel.intervals.slice();
  intervals[index] = { ...interval, sequence, durationMs, objects, config, issues: [] };
  return { ...channel, intervals };
}

export function resetChannelInterval(channel: ChannelTransitionDraft, objectOf: ObjectOf) {
  const intervals = channel.intervals.slice();
  intervals[channel.index] = defaultChannelInterval(channel, objectOf);
  return selectChannelInterval({ ...channel, intervals }, channel.index, channel.objectId);
}

/** 只写有时长的自定义区间，恢复默认的那一对不再保存；单帧前面以前存的不动 */
const savedConfigOf = ({ config, durationMs, toSingleFrame }: Interval) =>
  config && (durationMs > 0 || toSingleFrame) ? [config] : [];

/** 与工程里保存的区间比较。 */
export function channelTransitionsChanged({ intervals, saved }: ChannelTransitionDraft): boolean {
  const current = intervals.flatMap(savedConfigOf);
  if (current.length !== saved.length) return true;
  const byFrom = new Map(saved.map((item) => [item.fromEntryId, item]));
  return current.some((config) => !areSemanticallyEqual(config, byFrom.get(config.fromEntryId)));
}

export function validateChannelIntervals(
  channel: PlanSource & Pick<ChannelTransitionDraft, "intervals">, objectOf: ObjectOf,
  validation: SequenceValidationContext,
) {
  const configs: ChannelTransitionConfig[] = [];
  for (const [index, { config }] of channel.intervals.entries()) {
    const plan = planInterval(channel, index, objectOf, config, validation);
    if (plan.issues.length) return { error: plan.issues[0], index };
    configs.push(...savedConfigOf(plan));
  }
  return { configs };
}
