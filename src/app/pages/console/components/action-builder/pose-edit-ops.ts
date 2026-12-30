import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import type { ProjectSetup, VirtualAxisId } from "@/app/project/project-document-types";
import {
  alignBlocks, applyPoseValues, batchTimes, bendShape, liftBlocks, mirrorPoses, moveBlocks, orderBlocks, orderSpanMs,
  orderWave, scaleRates, scaleSpread, setAxis, setTurnWay, shiftAxis, stretchBlocks, turnBlocks,
  type BatchContext, type Followers, type ShapeHandle,
} from "./batch-ops";
import type { RotaryAxisId } from "@/app/project/rotary-travel";
import { turnAmountText, type RotaryTurnChange, type TurnWay } from "../rotary-turn-control";
import type { BatchOp } from "./pose-edit-store";
import {
  batchCount, mirrorPartners, orderShares, ringFromMiddle, stageShares, stageSides,
  type StageAxis, type StageOrder, type StagePoint,
} from "./stage-points";
import { poseMoments } from "./timeline/pose-moments";
import { blockObjectIds } from "./timeline/timeline-snap";
import type { AxisRow } from "./virtual-axis-edit";

/**
 * 动作页能对一批位姿做的改动。每一处都写明叫什么、换一批模型和时刻怎么照样再做，
 * 右侧面板、小图、时间轴拖动用同一套，“照样改”才接得上。
 */

type PoseEditEnv = {
  context: BatchContext;
  pointOf: (objectId: number) => StagePoint | undefined;
  /** 这台的这根轴在面板的哪一行：只改这一行管的那几台 */
  rowKeyOf: (objectId: number, axis: VirtualAxisId) => string | undefined;
  /** 照镜子以后对面那台的值 */
  mirrored: (pose: KeyframePose, fromId: number, toId: number, axis: StageAxis) => KeyframePose;
  followers: (sequence: ActionSequenceConfig, blockIds: readonly string[]) => Followers;
  setup: Pick<ProjectSetup, "controlledObjects" | "motors"> | undefined;
};

export type MirrorKind =
  /** 两边对调 */
  | "swap"
  /** 右边照左边（前边照后边） */
  | "start"
  /** 左边照右边（后边照前边） */
  | "end";

const round1 = (value: number): number => Math.round(value * 10) / 10;
export const percentLabel = (factor: number): string => `${Math.round(factor * 100)}%`;
const liftLabel = (upMm: number): string => `${upMm > 0 ? "↑" : "↓"}${Math.abs(round1(upMm))}`;
const signedLabel = (value: number): string => `${value > 0 ? "+" : "−"}${Math.abs(round1(value))}`;
const turnLabel = (clockwise: number): string => `${clockwise > 0 ? "↻" : "↺"}${turnAmountText(clockwise)}`;
const TURN_WAY_LABEL: Record<TurnWay, string> = { 0: "走短弧", 1: "顺时针转", [-1]: "逆时针转" };
const laterLabel = (seconds: number): string => `${seconds < 0 ? "早" : "晚"} ${Math.abs(round1(seconds))} s`;

const SWEEP_LABEL: Record<number, string> = { 0: "从左往右", 90: "从后往前", 180: "从右往左", 270: "从前往后" };
export const orderLabel = (order: StageOrder): string => {
  if (order.kind === "random") return "打乱";
  if (order.kind === "sweep") return SWEEP_LABEL[((order.deg % 360) + 360) % 360] ?? "斜着扫";
  if (!order.flat) return "往外散";
  return order.inward ? "两边往中间" : "中间往两边";
};

/** 拱顶在哪：偏得不多就算中间 */
const peakLabel = (axis: StageAxis, peak: number): string => {
  if (peak >= 0.4 && peak <= 0.6) return "中间";
  if (axis === "u") return peak < 0.5 ? "偏左" : "偏右";
  return peak < 0.5 ? "偏后" : "偏前";
};
const END_LABEL: Record<StageAxis, readonly [string, string]> = { u: ["左边", "右边"], w: ["后边", "前边"] };

type AlignTarget = { at: "first" } | { at: "last" } | { at: "cursor"; atMs: number };

export type PoseEditOps = ReturnType<typeof createPoseEditOps>;

export const createPoseEditOps = ({ context, pointOf, rowKeyOf, mirrored, followers, setup }: PoseEditEnv) => {
  const blocksIn = (sequence: ActionSequenceConfig, blockIds: readonly string[]) =>
    sequence.blocks.filter((block) => blockIds.includes(block.id));
  const pointsIn = (sequence: ActionSequenceConfig, blockIds: readonly string[]): StagePoint[] =>
    [...new Set(blocksIn(sequence, blockIds).flatMap(blockObjectIds))].flatMap((id) => pointOf(id) ?? []);
  const lifting = (sequence: ActionSequenceConfig, blockIds: readonly string[]): string[] =>
    blocksIn(sequence, blockIds)
      .filter((block) => blockObjectIds(block).every((id) => context.liftSign(id) !== undefined))
      .map((block) => block.id);
  const inRow = (sequence: ActionSequenceConfig, blockIds: readonly string[], row: Pick<AxisRow, "axis" | "key">) =>
    blocksIn(sequence, blockIds)
      .filter((block) => blockObjectIds(block).every((id) => rowKeyOf(id, row.axis) === row.key))
      .map((block) => block.id);
  /** 选中的块按每一下分开 */
  const momentsIn = (sequence: ActionSequenceConfig, blockIds: readonly string[]): string[][] => {
    const owners = [...new Set(blocksIn(sequence, blockIds).flatMap(blockObjectIds))];
    return poseMoments(sequence, owners)
      .map((moment) => moment.blocks.flatMap((block) => (blockIds.includes(block.id) ? [block.id] : [])))
      .filter((ids) => ids.length > 0);
  };

  return {
    /** 升高，往上为正 */
    lift: (upMm: number): BatchOp => ({
      label: liftLabel(upMm),
      sum: { id: "lift", amount: upMm, label: liftLabel },
      run: (sequence, ids) => liftBlocks(sequence, ids, upMm, context),
    }),
    /** 旋转、摆动加减同样多 */
    shift: (row: Pick<AxisRow, "axis" | "key" | "label">, delta: number): BatchOp => ({
      label: `${row.label}${signedLabel(delta)}`,
      sum: { id: row.key, amount: delta, label: (total) => `${row.label}${signedLabel(total)}` },
      run: (sequence, ids) => shiftAxis(sequence, inRow(sequence, ids, row), row.axis, delta, context),
    }),
    /** 转动轴多转、少转，俯视顺时针为正 */
    turn: (row: Pick<AxisRow, "axis" | "key" | "label">, clockwise: number): BatchOp => ({
      label: turnLabel(clockwise),
      sum: { id: row.key, amount: clockwise, label: turnLabel },
      run: (sequence, ids) => turnBlocks(sequence, inRow(sequence, ids, row), row.axis, clockwise, context),
    }),
    /** 往哪边转过来、多转几圈 */
    turnWay: (row: Pick<AxisRow, "axis" | "key">, change: RotaryTurnChange): BatchOp => ({
      label: change.moreTurns ? (change.moreTurns > 0 ? "多转一圈" : "少转一圈") : TURN_WAY_LABEL[change.way ?? 0],
      run: (sequence, ids) =>
        setTurnWay(sequence, inRow(sequence, ids, row), row.axis as RotaryAxisId, change, context),
    }),
    /** 设成同一个值 */
    set: (row: Pick<AxisRow, "axis" | "key" | "label" | "unit">, value: number): BatchOp => ({
      label: `${row.label} ${round1(value)} ${row.unit}`,
      run: (sequence, ids) => setAxis(sequence, inRow(sequence, ids, row), row.axis, value, context),
    }),
    /** 高低差按比例：0 是拉平，−1 是上下翻 */
    spread: (factor: 0 | -1): BatchOp => ({
      label: factor === 0 ? "拉平" : "上下翻",
      least: 2,
      run: (sequence, ids) => scaleSpread(sequence, momentsIn(sequence, lifting(sequence, ids)), factor, context),
    }),
    /** 拉造型 */
    bend: (handle: ShapeHandle, upMm: number, axis: StageAxis, peak = 0.5): BatchOp => ({
      label: `${handle === "middle" ? peakLabel(axis, peak) : END_LABEL[axis][handle === "start" ? 0 : 1]}${liftLabel(upMm)}`,
      least: 3,
      run: (sequence, ids) => {
        const own = lifting(sequence, ids);
        return bendShape(sequence, own, stageShares(pointsIn(sequence, own), axis), { handle, upMm, peak }, context);
      },
    }),
    mirror: (kind: MirrorKind, axis: StageAxis): BatchOp => {
      const [start, end] = END_LABEL[axis];
      return {
        label:
          kind === "swap" ? (axis === "u" ? "左右对调" : "前后对调")
            : kind === "start" ? `${end}照${start}` : `${start}照${end}`,
        least: 2,
        run: (sequence, ids) => {
          const points = pointsIn(sequence, ids);
          const sides = stageSides(points, axis);
          const takes = (id: number) => kind === "swap" || sides.get(id) === (kind === "start" ? 1 : -1);
          return mirrorPoses(
            sequence, momentsIn(sequence, ids), mirrorPartners(points, axis), takes,
            (pose, fromId, toId) => mirrored(pose, fromId, toId, axis), context,
          );
        },
      };
    },
    /** 照另一个造型摆 */
    shape: (name: string, valuesOf: (objectId: number) => KeyframePose | undefined): BatchOp => ({
      label: `照${name}`,
      least: "never",
      run: (sequence, ids) => applyPoseValues(sequence, ids, (block) => valuesOf(block.objectId), context),
    }),
    /** 单帧走得慢一点、快一点 */
    rates: (factor: number): BatchOp => ({
      label: `速度 ${percentLabel(factor)}`,
      run: (sequence, ids) =>
        setup ? scaleRates(sequence, ids, factor, setup) : { ok: true, sequence, clamped: [] },
    }),
    /** 早一点、晚一点 */
    move: (deltaMs: number): BatchOp => ({
      label: laterLabel(deltaMs / 1000),
      sum: { id: "time", amount: deltaMs / 1000, label: laterLabel },
      run: (sequence, ids) => moveBlocks(sequence, ids, deltaMs, followers(sequence, ids)),
    }),
    /** 错峰拉开或收拢到总共这么久 */
    stretch: (spanMs: number): BatchOp => ({
      label: `错开 ${round1(spanMs / 1000)} s`,
      least: 2,
      run: (sequence, ids) => stretchBlocks(sequence, ids, spanMs),
    }),
    /** 每批隔这么久 */
    gap: (gapMs: number): BatchOp => ({
      label: `隔 ${round1(gapMs / 1000)} s`,
      least: 2,
      run: (sequence, ids) => stretchBlocks(sequence, ids, gapMs * (batchTimes(sequence, ids).length - 1)),
    }),
    align: (target: AlignTarget): BatchOp => ({
      label: target.at === "first" ? "一起到最早" : target.at === "last" ? "一起到最晚" : "一起到游标",
      least: target.at === "cursor" ? "never" : 2,
      run: (sequence, ids) => {
        const times = batchTimes(sequence, ids);
        const atMs = target.at === "cursor" ? target.atMs : target.at === "first" ? times[0] : times.at(-1);
        return atMs === undefined
          ? { ok: false, reason: "missing-block" }
          : alignBlocks(sequence, ids, atMs, followers(sequence, ids) !== "none");
      },
    }),
    /** 谁先到 */
    arrange: (order: StageOrder): BatchOp => ({
      label: orderLabel(order),
      least: 3,
      run: (sequence, ids) => {
        const points = pointsIn(sequence, ids);
        // 中间往两边的“中间”按这一批自己的位置算，换一批照样改也对
        const own = order.kind === "ring" && order.flat ? ringFromMiddle(points, order) : order;
        const shares = orderShares(points, own);
        const [block] = blocksIn(sequence, ids);
        if (ids.length === 1 && block?.kind === "dynamic-preset") {
          return orderWave(sequence, block.id, shares, own.kind === "sweep" ? 180 - own.deg : 0);
        }
        return orderBlocks(sequence, ids, shares, orderSpanMs(sequence, ids, batchCount(shares)));
      },
    }),
  };
};
