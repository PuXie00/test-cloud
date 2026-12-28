import type { VirtualAxisId } from "../project-document-types";
import { getPresetDefinition, resolvePreset } from "./preset-registry";
import { resolveActionSequence } from "./resolve-sequence";
import { refContentAsSequence } from "./sequence-ref";
import { refSegmentRef, SEQUENCE_REF_MAX_DEPTH, SEQUENCE_REF_SEPARATOR } from "./sequence-ref-expand";
import { planSingleFrame, type SingleFrameInput } from "./single-frame";
import { departsSeparately } from "./single-frame-shape";
import type { ActionSequenceConfig, KeyframePose, MotionSegmentConfig, PoseBlock, SequenceRefBlock, TimelineBlock } from "./types";

const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

/** 只识别被引用的错峰动作。直接执行单帧仍走原来的准备流程。 */
export const hasStaggeredRefs = (sequence: Pick<ActionSequenceConfig, "blocks">, depth = 0): boolean =>
  sequence.blocks.some(block => block.kind === "sequence-ref" &&
    (depth >= SEQUENCE_REF_MAX_DEPTH || departsSeparately(block.content) || hasStaggeredRefs(block.content, depth + 1)));

type Result = { status: "ready"; sequence: ActionSequenceConfig } | { status: "error"; message: string };
type Edges = Map<string, { first: string; last: string }>;
type Expanded = { sequence: ActionSequenceConfig; edges: Edges };
type Positions = Map<number, KeyframePose>;

const startOf = (block: TimelineBlock) => block.kind === "dynamic-preset" ? block.startMs : block.atMs;
const idsOf = (block: TimelineBlock) => "objectId" in block ? [block.objectId] : block.orderedObjectIds;

/** 上一块只更新它实际指定的轴，不能读解析器按后续目标补出来的经过值。 */
const remember = (positions: Positions, block: TimelineBlock) => {
  const set = (id: number, pose: KeyframePose) => positions.set(id, { ...positions.get(id), ...pose });
  if (block.kind === "pose") set(block.objectId, block.pose);
  else if (block.kind === "sequence-ref") {
    for (const inner of [...block.content.blocks].sort((a, b) => startOf(a) - startOf(b))) remember(positions, inner);
  } else if (block.kind !== "instruction") {
    const owned = getPresetDefinition(block.presetId)?.ownedAxes ?? AXES;
    for (const point of resolvePreset(block)) {
      set(point.objectId, Object.fromEntries(owned.map(axis => [axis, point.pose[axis]])));
    }
  }
};

/** 把原来的一个位姿端点拆成入口、出口。前段接到起点，后段从整条引用的末帧出发。 */
const materialize = (input: SingleFrameInput, ref: SequenceRefBlock, positions: Positions): Expanded => {
  const source = refContentAsSequence(ref.content, ref.sequenceId);
  const sequence = { ...source, trajectoryMode: input.sequence.trajectoryMode };
  const plan = planSingleFrame({ ...input, sequence, livePoses: positions });
  if (plan.status === "error") throw new Error(`「${source.name}」${plan.message}`);
  const run = plan.status === "ready" ? plan.run : undefined;
  const departures = plan.status === "ready" ? plan.run.departures : plan.departures;
  const edges: Edges = new Map();
  const blocks: PoseBlock[] = [];
  const original = new Map<number, string>();
  for (const block of source.blocks) {
    if (block.kind === "pose") original.set(block.objectId, block.id);
    if (block.kind === "static-preset") {
      for (const point of resolvePreset(block)) original.set(point.objectId, point.sourceRef);
    }
  }
  const groups = new Map<number, PoseBlock[]>();
  for (const block of run?.sequence.blocks ?? []) {
    if (block.kind !== "pose") continue;
    const group = groups.get(block.objectId) ?? [];
    group.push(block);
    groups.set(block.objectId, group);
  }
  const endMs = Math.max(...departures.map(row => row.arriveMs));
  for (const row of departures) {
    const id = original.get(row.objectId)!;
    const points = groups.get(row.objectId) ?? [];
    if (row.inPlace) {
      // 单独执行时可直接结束。作为引用仍要保留父时间轴里的等待和后续区间端点。
      const hold = (atMs: number): PoseBlock => ({
        id: `hold-${row.objectId}@${atMs}`, kind: "pose", objectId: row.objectId, atMs, pose: row.from,
      });
      if (!points.length) points.push(hold(0));
      if (row.departMs > 0) points.push(hold(row.departMs));
    }
    const first = points[0]!;
    const last = points[points.length - 1]!;
    // 单帧的短弧覆盖目标按模型存放，复用到父动作会覆盖同轴的其它 Move。
    const wrapped = run?.moveTargets.get(row.objectId);
    if (wrapped && AXES.some(axis => wrapped[axis] !== undefined &&
      Math.abs(last.pose[axis]! - wrapped[axis]!) > 1e-8)) {
      const name = input.objects.find(object => object.id === row.objectId)?.name ?? row.objectId;
      throw new Error(`「${source.name}」的「${name}」需要跨过行程端点，无法按短弧引用`);
    }
    // 先到位的模型仍归本段占用。显式保持到段尾，防止后面的父位姿从到位时刻开始插值。
    if (last.atMs < endMs) points.push({ ...last, id: `${last.id}@end`, atMs: endMs });
    edges.set(id, { first: first.id, last: points.at(-1)!.id });
    blocks.push(...points);
  }
  return { sequence: { ...sequence, blocks, segments: run?.sequence.segments ?? [] }, edges };
};

const remap = (segments: MotionSegmentConfig[], edges: Edges) => segments.flatMap(segment => {
  const fromRef = edges.get(segment.fromRef)?.last ?? segment.fromRef;
  const toRef = edges.get(segment.toRef)?.first ?? segment.toRef;
  return fromRef === toRef ? [] : [{ ...segment, fromRef, toRef }];
});

/** 两条引用共用一帧时，后条首次指定的轴仍需把准备实位写到这帧，避免从后面的目标反填。 */
const supplementPose = (blocks: TimelineBlock[], key: string, values: KeyframePose): TimelineBlock[] => {
  let index = blocks.findIndex(block => block.id === key);
  if (index < 0) index = blocks.findIndex(block =>
    block.kind === "sequence-ref" && key.startsWith(block.id + SEQUENCE_REF_SEPARATOR));
  const block = blocks[index];
  const updated = blocks.slice();
  if (block?.kind === "pose") updated[index] = { ...block, pose: { ...values, ...block.pose } };
  else if (block?.kind === "sequence-ref") {
    updated[index] = {
      ...block, content: {
        ...block.content, blocks: supplementPose(block.content.blocks, key.slice(block.id.length + 1), values),
      },
    };
  } else throw new Error("相邻引用起点的轴位置无法合并");
  return updated;
};

/** 相邻两条引用共用边界帧。前一条的末帧已停稳，把从这帧直接出发的区间移到父层。 */
const joinReferences = (
  before: SequenceRefBlock, ref: SequenceRefBlock, child: ActionSequenceConfig,
  edges: Edges, bridges: MotionSegmentConfig[],
) => {
  const previous = resolveActionSequence(refContentAsSequence(before.content, before.sequenceId));
  const replacements = new Map<string, string>();
  let joined = before;
  child.blocks = child.blocks.filter(point => {
    if (point.kind !== "pose" || point.atMs !== 0) return true;
    const last = previous.posesByObject.get(point.objectId)?.at(-1);
    if (!last || before.atMs + last.atMs !== ref.atMs) return true;
    if (last.unsetAxes?.some(axis => point.pose[axis] !== undefined)) {
      const blocks = supplementPose(joined.content.blocks, last.sourceRef, point.pose);
      joined = { ...joined, content: { ...joined.content, blocks } };
    }
    const prior = refSegmentRef(before.id, last.sourceRef);
    replacements.set(point.id, prior);
    const current = refSegmentRef(ref.id, point.id);
    for (const pair of edges.values()) {
      if (pair.first === current) pair.first = prior;
      if (pair.last === current) pair.last = prior;
    }
    return false;
  });
  child.segments = child.segments.filter(segment => {
    const fromRef = replacements.get(segment.fromRef);
    if (!fromRef) return true;
    bridges.push({ ...segment, fromRef, toRef: refSegmentRef(ref.id, segment.toRef) });
    return false;
  });
  return joined;
};

/** 按时间而非保存顺序处理，嵌套引用在各自的局部时间轴上展开，偏移仍由普通引用解析器累加。 */
const expandLevel = (
  input: SingleFrameInput, sequence: ActionSequenceConfig, positions: Positions, depth: number,
  selected?: ReadonlySet<string>,
): Expanded => {
  if (depth >= SEQUENCE_REF_MAX_DEPTH) throw new Error("动作引用层数过多");
  const edges: Edges = new Map();
  const bridges: MotionSegmentConfig[] = [];
  const occupied = new Map<number, { until: number; name: string }>();
  const blocks: TimelineBlock[] = [];
  const ordered = [...sequence.blocks].sort((a, b) =>
    startOf(a) - startOf(b) || Number(b.kind === "pose") - Number(a.kind === "pose"));
  for (const block of ordered) {
    if (block.kind === "instruction") {
      blocks.push(block);
      continue;
    }
    for (const id of idsOf(block)) {
      const prior = occupied.get(id);
      if (prior && startOf(block) < prior.until) {
        const name = input.objects.find(object => object.id === id)?.name ?? id;
        throw new Error(`「${prior.name}」中的「${name}」占用到 ${prior.until / 1000} 秒，与后续动作重叠`);
      }
    }
    if (block.kind !== "sequence-ref" || (selected && !selected.has(block.id)) ||
      (!departsSeparately(block.content) && !hasStaggeredRefs(block.content))) {
      remember(positions, block);
      blocks.push(block);
      continue;
    }
    const expanded = departsSeparately(block.content)
      ? materialize(input, block, positions)
      : expandLevel(input, refContentAsSequence(block.content, block.sequenceId), new Map(positions), depth + 1);
    const child = expanded.sequence;
    const inner = (key: string) => refSegmentRef(block.id, key);
    for (const [key, pair] of expanded.edges) {
      edges.set(inner(key), { first: inner(pair.first), last: inner(pair.last) });
    }
    // 父位姿恰在引用起点时，它已被用作出发实位。合并同一时刻的姿态，保留未参与本次运动的轴。
    let entrance: ReturnType<typeof resolveActionSequence>["initialPoseByObject"] | undefined;
    for (const id of block.orderedObjectIds) {
      const index = blocks.findIndex(item => item.kind === "pose" && item.objectId === id && item.atMs === block.atMs);
      if (index < 0) continue;
      entrance ??= resolveActionSequence(child).initialPoseByObject;
      const first = entrance.get(id);
      if (!first || first.atMs !== 0 || ![...expanded.edges.values()].some(pair => pair.first === first.sourceRef)) continue;
      const previous = blocks[index] as PoseBlock;
      child.blocks = supplementPose(child.blocks, first.sourceRef, previous.pose);
      blocks.splice(index, 1);
      edges.set(previous.id, { first: inner(first.sourceRef), last: inner(first.sourceRef) });
    }
    for (const [index, previous] of blocks.entries()) {
      if (previous.kind === "sequence-ref" && previous.atMs + previous.durationMs === block.atMs) {
        blocks[index] = joinReferences(previous, block, child, edges, bridges);
      }
    }
    const resolved = resolveActionSequence(child);
    const durationMs = resolved.totalMs;
    // 旧相邻引用之间的隐式等待点可能已变成显式首末帧，原区间端点仍应能找到这些帧。
    for (const [id, row] of resolved.posesByObject) {
      const first = row[0]!;
      const last = row.at(-1)!;
      if (first.atMs === 0) edges.set(inner(`hold-start:${id}`), { first: inner(first.sourceRef), last: inner(first.sourceRef) });
      if (last.atMs === durationMs) edges.set(inner(`hold-end:${id}`), { first: inner(last.sourceRef), last: inner(last.sourceRef) });
    }
    const updated = {
      ...block, durationMs,
      content: { ...block.content, trajectoryMode: child.trajectoryMode, blocks: child.blocks, segments: child.segments },
    };
    for (const id of block.orderedObjectIds) {
      occupied.set(id, { until: block.atMs + durationMs, name: block.content.name });
    }
    remember(positions, updated);
    blocks.push(updated);
  }
  return { sequence: { ...sequence, blocks, segments: [...remap(sequence.segments, edges), ...bridges] }, edges };
};

/** 只构造副本。编辑器拆解时可指定顶层引用，准备和预览默认展开全部。 */
export const expandStaggeredRefs = (input: SingleFrameInput, selected?: ReadonlySet<string>): Result => {
  if (!hasStaggeredRefs(input.sequence)) return { status: "ready", sequence: input.sequence };
  try {
    const { sequence, edges } = expandLevel(input, input.sequence, new Map(input.livePoses), 0, selected);
    const resolved = resolveActionSequence(sequence);
    const starts = new Set([...edges.values()].map(pair => pair.first));
    for (const [objectId, first] of resolved.initialPoseByObject) {
      if (first.atMs <= 0 || !starts.has(first.sourceRef)) continue;
      // 只有延时引用时也从父时钟 0 开始，不能把引用开始时间当作接入帧。
      const pose: KeyframePose = { ...first.pose };
      for (const axis of first.unsetAxes ?? []) delete pose[axis];
      sequence.blocks.push({ kind: "pose", id: `wait-for-ref:${objectId}`, atMs: 0, objectId, pose });
    }
    return { status: "ready", sequence };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "错峰单帧引用无法展开" };
  }
};
