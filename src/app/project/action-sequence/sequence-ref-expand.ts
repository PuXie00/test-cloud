import type { VirtualAxisId } from "../project-document-types";
import { ROTARY_AXES, SHORTEST } from "../rotary-travel";
import { isAxisSet, wrapRotaryPose } from "./keyframe-pose";
import type { ResolvedActionSequence } from "./resolve-sequence";
import type {
  ActionSequenceConfig,
  KeyframePose,
  MotionSegmentConfig,
  PoseBlock,
  SequenceRefBlock,
  TimelineBlock,
} from "./types";

/** 展开后里面块的 id：引用块 id + 分隔符 + 原来的 id（嵌套的一层层接上） */
export const SEQUENCE_REF_SEPARATOR = "~";

/** 嵌套引用最多展开这么多层（引用时已防住绕回自己，这里只防坏数据） */
export const SEQUENCE_REF_MAX_DEPTH = 8;

const PRESET_REF_PREFIX = "preset:";
const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

export const refInnerId = (refBlockId: string, innerId: string): string =>
  `${refBlockId}${SEQUENCE_REF_SEPARATOR}${innerId}`;

/** 区间端点加上引用块的前缀：位姿端点是块 id，预设关键点是 preset:<块 id>:<物体>:<序号> */
export const refSegmentRef = (refBlockId: string, ref: string): string =>
  ref.startsWith(PRESET_REF_PREFIX)
    ? `${PRESET_REF_PREFIX}${refInnerId(refBlockId, ref.slice(PRESET_REF_PREFIX.length))}`
    : refInnerId(refBlockId, ref);

const blockStartMs = (block: TimelineBlock): number =>
  block.kind === "dynamic-preset" ? block.startMs : block.atMs;

const blockEndMs = (block: TimelineBlock): number =>
  block.kind === "dynamic-preset"
    ? block.endMs
    : block.kind === "sequence-ref"
      ? block.atMs + block.durationMs
      : block.atMs;

const blockObjectIds = (block: TimelineBlock): number[] =>
  block.kind === "pose" || block.kind === "instruction" ? [block.objectId] : block.orderedObjectIds;

const shiftBlock = (block: TimelineBlock, offsetMs: number): TimelineBlock =>
  block.kind === "dynamic-preset"
    ? { ...block, startMs: block.startMs + offsetMs, endMs: block.endMs + offsetMs }
    : { ...block, atMs: block.atMs + offsetMs };

/**
 * 每个物体最早、最晚的动作块是位姿时，引用里在这两帧停住：
 * 单独播放这条序列时首尾都是静止的，接在别的动作后面也一样，不和前后连成一条曲线。
 */
const edgeBlocks = (blocks: readonly TimelineBlock[]) => {
  const first = new Map<number, TimelineBlock>();
  const last = new Map<number, TimelineBlock>();
  for (const block of blocks) {
    if (block.kind === "instruction") continue;
    for (const objectId of blockObjectIds(block)) {
      const earliest = first.get(objectId);
      if (!earliest || blockStartMs(block) < blockStartMs(earliest)) first.set(objectId, block);
      const latest = last.get(objectId);
      if (!latest || blockEndMs(block) > blockEndMs(latest)) last.set(objectId, block);
    }
  }
  return { first, last };
};

const stoppedPose = (pose: PoseBlock): PoseBlock => {
  const { passSpeedModes: _modes, ...rest } = pose;
  const passSpeeds: Partial<Record<VirtualAxisId, number>> = {};
  for (const axis of AXES) if (isAxisSet(pose.pose, axis)) passSpeeds[axis] = 0;
  return { ...rest, passSpeeds };
};

/** 每个物体的转动轴第一次设定值的那个位姿：从前面的动作进来时走短弧，不带它自己写的方向和圈数 */
const enteringPoses = (blocks: readonly TimelineBlock[]): ReadonlySet<TimelineBlock> => {
  const first = new Map<string, PoseBlock>();
  for (const block of blocks) {
    if (block.kind !== "pose") continue;
    for (const axis of ROTARY_AXES) {
      if (!block.approach?.[axis] || !isAxisSet(block.pose, axis)) continue;
      const key = `${block.objectId}:${axis}`;
      const earliest = first.get(key);
      if (!earliest || block.atMs < earliest.atMs) first.set(key, block);
    }
  }
  return new Set(first.values());
};

const enteredShortest = (pose: PoseBlock): PoseBlock => ({
  ...pose,
  approach: Object.fromEntries(Object.keys(pose.approach ?? {}).map((axis) => [axis, SHORTEST])),
});

type ExpandedContent = { blocks: TimelineBlock[]; segments: MotionSegmentConfig[] };
type ResolveFlat = (sequence: ActionSequenceConfig) => ResolvedActionSequence;

/** 每个模型只看相邻的两条引用。中间另有位姿或预设时，按该模型原有的编排走。 */
const joinedEdges = (blocks: readonly TimelineBlock[], explode?: ReadonlySet<string>) => {
  const edges = new Map<string, { starts: number[]; ends: number[] }>();
  if (blocks.filter((block) => block.kind === "sequence-ref").length < 2) return edges;
  const of = (ref: SequenceRefBlock) => {
    if (!edges.has(ref.id)) edges.set(ref.id, { starts: [], ends: [] });
    return edges.get(ref.id)!;
  };
  const previous = new Map<number, TimelineBlock>();
  for (const block of [...blocks].sort((a, b) => blockStartMs(a) - blockStartMs(b) || blockEndMs(a) - blockEndMs(b))) {
    if (block.kind === "instruction") continue;
    for (const id of blockObjectIds(block)) {
      const before = previous.get(id);
      previous.set(id, block);
      if (before?.kind !== "sequence-ref" || block.kind !== "sequence-ref" || blockEndMs(before) >= block.atMs) continue;
      if (explode && !explode.has(before.id) && !explode.has(block.id)) continue;
      of(before).ends.push(id);
      of(block).starts.push(id);
    }
  }
  return edges;
};

/** 一组块里的引用（嵌套的先展开）换成里面的块：id 加前缀、时刻加上引用的起点、首尾位姿停住 */
const expandBlocks = (
  blocks: readonly TimelineBlock[],
  segments: readonly MotionSegmentConfig[],
  depth: number,
  resolveFlat: ResolveFlat,
  onRefBlock?: (expandedId: string, refBlockId: string) => void,
  explode?: ReadonlySet<string>,
): ExpandedContent => {
  if (!blocks.some((block) => block.kind === "sequence-ref")) {
    return { blocks: [...blocks], segments: [...segments] };
  }
  if (depth >= SEQUENCE_REF_MAX_DEPTH) throw new Error("sequence references are nested too deep");
  const outBlocks: TimelineBlock[] = [];
  const outSegments: MotionSegmentConfig[] = [...segments];
  const edges = joinedEdges(blocks, explode);
  for (const block of blocks) {
    if (block.kind !== "sequence-ref") {
      outBlocks.push(block);
      continue;
    }
    const keep = explode && !explode.has(block.id);
    const joined = edges.get(block.id);
    if (keep) {
      outBlocks.push(block);
      if (!joined) continue;
    }
    const inner = expandBlocks(block.content.blocks, block.content.segments, depth + 1, resolveFlat);
    const { first, last } = edgeBlocks(inner.blocks);
    const entering = enteringPoses(inner.blocks);
    // 只在确有等待时解析已展开的内容一次。隐含端点归属引用，拆解时连同接缝另一侧的等待一起保留。
    if (joined) {
      let resolved: ResolvedActionSequence | undefined;
      const hold = (objectId: number, side: "start" | "end") => {
        const start = side === "start";
        const edge = (start ? first : last).get(objectId);
        if (!edge || (start ? blockStartMs(edge) === 0 : blockEndMs(edge) === block.durationMs)) return;
        resolved ??= resolveFlat({
          id: block.sequenceId, name: block.content.name, trajectoryMode: block.content.trajectoryMode, ...inner,
        });
        const points = resolved.posesByObject.get(objectId);
        const point = start ? points?.[0] : points?.at(-1);
        if (!point) return;
        // 老工程已把跨引用区间直接接到模型的实际首/末帧。保留原端点、时长和曲线。
        const actualRef = refSegmentRef(block.id, point.sourceRef);
        if (segments.some((segment) => (start ? segment.toRef : segment.fromRef) === actualRef)) return;
        const pose: KeyframePose = { ...wrapRotaryPose(point.pose, resolved.rotaryAxesByObject?.get(objectId)) };
        for (const axis of resolved.uncontrolledAxesByObject?.get(objectId) ?? []) delete pose[axis];
        const id = refInnerId(block.id, `hold-${side}:${objectId}`);
        const atMs = start ? block.atMs : blockEndMs(block);
        outBlocks.push(stoppedPose({ id, kind: "pose", objectId, atMs, pose }));
        onRefBlock?.(id, block.id);
      };
      for (const id of joined.starts) hold(id, "start");
      for (const id of joined.ends) hold(id, "end");
    }
    if (keep) continue;
    for (const innerBlock of inner.blocks) {
      const id = refInnerId(block.id, innerBlock.id);
      let mapped = shiftBlock({ ...innerBlock, id }, block.atMs);
      if (mapped.kind === "pose" && (first.get(mapped.objectId) === innerBlock || last.get(mapped.objectId) === innerBlock)) {
        mapped = stoppedPose(mapped);
      }
      if (mapped.kind === "pose" && entering.has(innerBlock)) mapped = enteredShortest(mapped);
      outBlocks.push(mapped);
      onRefBlock?.(id, block.id);
    }
    for (const config of inner.segments) {
      outSegments.push({
        ...config,
        fromRef: refSegmentRef(block.id, config.fromRef),
        toRef: refSegmentRef(block.id, config.toRef),
      });
    }
  }
  return { blocks: outBlocks, segments: outSegments };
};

export type ExpandedSequence = {
  /** 引用都换成里面的块后的序列；没有引用时就是原序列 */
  sequence: ActionSequenceConfig;
  /** 展开出来的块 id → 它所在的引用块（最外层）的 id */
  ownerOf: ReadonlyMap<string, string>;
};

/** 解析前展开引用：里面的块照常解析，解析完再把关键点、区间标成属于这个引用块 */
export const expandSequenceRefs = (
  sequence: ActionSequenceConfig,
  resolveFlat: ResolveFlat,
  explode?: ReadonlySet<string>,
): ExpandedSequence => {
  const ownerOf = new Map<string, string>();
  if (!sequence.blocks.some((block) => block.kind === "sequence-ref")) return { sequence, ownerOf };
  const expanded = expandBlocks(sequence.blocks, sequence.segments, 0, resolveFlat, (id, owner) => ownerOf.set(id, owner), explode);
  return { sequence: { ...sequence, blocks: expanded.blocks, segments: expanded.segments }, ownerOf };
};
