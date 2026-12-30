import { useMemo, type ReactNode } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { wrapRotaryPose } from "@/app/project/action-sequence/keyframe-pose";
import { resolvePreset } from "@/app/project/action-sequence/preset-registry";
import { uncontrolledAxesOf, type ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { moveRatesOf } from "@/app/project/action-sequence/single-frame";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { transitionDefaultsFor } from "@/app/project/action-sequence/transition-defaults";
import type { ActionSequenceConfig, DynamicPresetBlock, PoseBlock, StaticPresetBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import type { RotaryAxisId } from "@/app/project/rotary-travel";
import { RelativeAdjustmentButtons } from "../../relative-adjustment-buttons";
import { RelativeAxisRow } from "../../relative-axis-row";
import { clockwiseTravel, RotaryTurnControl, type RotaryTurnItem } from "../../rotary-turn-control";
import { blockStartMs } from "../batch-ops";
import { SPEED_LIMIT_TEXT } from "../batch-result-toast";
import { percentLabel } from "../pose-edit-ops";
import { batchKey, usePoseEdit, usePoseEditStore, type ValueTab } from "../pose-edit-store";
import { turnOriginOf } from "../rotary-edit";
import { detectOrder } from "../stage-points";
import { blockObjectIds } from "../timeline/timeline-snap";
import { useActionBuilder } from "../use-action-builder";
import { useBatchEdit } from "../use-batch-edit";
import { useProjectSetup } from "../use-project-setup";
import { axisRowLabel, intersectAxisRange, type AxisRow } from "../virtual-axis-edit";
import { VirtualAxisRow } from "../virtual-axis-row";
import { OrderRow } from "./order-row";
import { ReadoutInput } from "./readout-input";
import { ShapeGallery } from "./shape-gallery";
import { StageCard } from "./stage-card";

export type EditableBlock = PoseBlock | StaticPresetBlock | DynamicPresetBlock;
export const isEditableBlock = (block: TimelineBlock): block is EditableBlock =>
  block.kind === "pose" || block.kind === "static-preset" || block.kind === "dynamic-preset";

const VALUE_TABS: readonly { id: ValueTab; label: string }[] = [
  { id: "abs", label: "绝对" },
  { id: "rel", label: "相对" },
  { id: "shape", label: "造型" },
];

const PERCENTS = [0.5, 0.7, 0.8, 0.9, 1.1, 1.25] as const;

type EditRow = AxisRow & {
  /** 选中的块在这根轴上的值；undefined 是不设定（经过） */
  values: (number | undefined)[];
  /** 有预设：不能设成同一个值 */
  hasPreset: boolean;
};

const Card = ({ children }: { children: ReactNode }) => <div className="mb-2 rounded-md bg-muted p-3">{children}</div>;

const CardHead = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex min-h-5 items-center justify-between gap-2 text-body-sm">
    <span className="truncate text-foreground">{title}</span>
    {children}
  </div>
);

const Readout = ({ children }: { children: ReactNode }) => (
  <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">{children}</span>
);

type PoseTurn = RotaryTurnItem & { durationMs?: number };

/** 只选一段时写从哪转来、转多快：满一圈写每圈几秒，不到一圈写平均速度 */
const TurnReadout = ({ turns: [turn, ...others] }: { turns: readonly PoseTurn[] }) => {
  const travel = turn && others.length === 0 ? Math.abs(clockwiseTravel(turn) ?? 0) : 0;
  if (!turn?.durationMs || travel < 0.05) return null;
  const seconds = turn.durationMs / 1000;
  const round1 = (value: number) => Math.round(value * 10) / 10;
  return (
    <div className="flex justify-between pl-14 text-body-sm text-muted-foreground tabular-nums">
      <span>从 {round1(turn.from!)}°</span>
      <span>{travel >= 360 ? `每圈 ${round1((seconds * 360) / travel)} s` : `平均 ${round1(travel / seconds)} °/s`}</span>
    </div>
  );
};

const rangeText = (values: readonly number[], format: (value: number) => string): string => {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return low === high ? format(low) : `${format(low)} – ${format(high)}`;
};

/**
 * 选中的一批位姿、预设直接在这里改：小图（谁、摆成什么样）、数值（改多少）、时间（什么时候）。
 * 选一台和选一批用同一套；axisAside 是单台时每根轴旁边的「经过」开关。
 */
export const PoseQuickEdit = ({ sequence, resolved, blocks, axisAside }: {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  blocks: readonly EditableBlock[];
  axisAside?: (axis: VirtualAxisId) => ReactNode;
}) => {
  const { cursorMs } = useActionBuilder();
  const setup = useProjectSetup();
  const display = useSessionDisplayLengthUnit();
  const store = usePoseEditStore();
  const drawn = usePoseEdit((state) => state.order);
  const edit = useBatchEdit();
  const { ops, context, pointOf, rowsOf, commit } = edit;
  const valueTab = usePoseEdit((state) => state.valueTab);

  const blockIds = blocks.map((block) => block.id);
  const key = batchKey(blockIds);

  const poses = blocks.filter((block): block is PoseBlock => block.kind === "pose");
  const objectIds = useMemo(() => [...new Set(blocks.flatMap(blockObjectIds))], [key, blocks]);
  const singleFrame = isSingleFrame(sequence);
  /** 每台只选了一下，才谈得上谁先谁后、一起到 */
  const onePerObject =
    blocks.every((block) => block.kind !== "dynamic-preset") &&
    blocks.flatMap(blockObjectIds).length === objectIds.length;

  const rows = useMemo((): EditRow[] => {
    const values = new Map<string, { value: number | undefined; objectId: number; preset: boolean }[]>();
    const add = (axis: VirtualAxisId, item: { value: number | undefined; objectId: number; preset: boolean }) =>
      values.set(axis, [...(values.get(axis) ?? []), item]);
    for (const block of blocks) {
      if (block.kind === "pose") {
        for (const axis of ["v1", "v2", "v3"] as const) add(axis, { value: block.pose[axis], objectId: block.objectId, preset: false });
        continue;
      }
      try {
        for (const point of resolvePreset(block)) add("v1", { value: point.pose.v1, objectId: point.objectId, preset: true });
      } catch {
        // 参数不完整的预设：下面的参数表单里会提示，这里不列
      }
    }
    return rowsOf(objectIds).flatMap((row) => {
      const own = (values.get(row.axis) ?? []).filter((item) => row.objectIds.includes(item.objectId));
      if (own.length === 0) return [];
      return [{
        ...row,
        objectIds: [...new Set(own.map((item) => item.objectId))],
        values: own.map((item) => item.value),
        hasPreset: own.some((item) => item.preset),
      }];
    });
  }, [blocks, objectIds, rowsOf]);

  const atMsOf = useMemo(
    () => new Map(blocks.flatMap((block) => blockObjectIds(block).map((id) => [id, blockStartMs(block)] as const))),
    [blocks],
  );
  const points = objectIds.flatMap((id) => pointOf(id) ?? []);
  const order = onePerObject ? detectOrder(points, atMsOf, drawn?.key === key ? drawn.order : null) : null;
  const wave = blocks.length === 1 && blocks[0]!.kind === "dynamic-preset" && blocks[0]!.presetId === "dynamic-wave";
  const canOrder = points.length > 2 && ((onePerObject && poses.length === blocks.length) || wave);
  const canAlign = onePerObject && blocks.length > 1;
  const canShape = poses.length === blocks.length && onePerObject && rows.some((row) => row.lifts);
  // 预设各台的值由参数算出来，设不成同一个
  const tabs = VALUE_TABS.filter(({ id }) =>
    id === "abs" ? rows.some((row) => !row.hasPreset) : id === "rel" || canShape);
  const tab = tabs.some(({ id }) => id === valueTab) ? valueTab : tabs[0]!.id;

  // 只选一台时，不设定的轴写出这一帧经过哪里；整条动作都不控制的轴没有值
  const lone = blocks.length === 1 && blocks[0]!.kind === "pose" ? blocks[0]! : null;
  const throughOf = (axis: VirtualAxisId): number | undefined => {
    if (!lone || uncontrolledAxesOf(resolved, lone.objectId).includes(axis)) return undefined;
    const point = resolved.poses.find((item) => item.sourceBlockId === lone.id);
    return point && wrapRotaryPose(point.pose, resolved.rotaryAxesByObject?.get(lone.objectId))[axis];
  };

  /**
   * 这根转动轴上选中的位姿各自怎么转过来。第一个位姿没有前一段（准备时走短弧过去），不列；
   * 单帧从实机位置走，只知道转法，不知道转多少。
   */
  const turnsOf = (row: EditRow): PoseTurn[] =>
    poses.flatMap((pose): PoseTurn[] => {
      const sign = context.turnSign?.(pose.objectId, row.axis);
      const target = pose.pose[row.axis];
      if (!sign || target === undefined || !row.objectIds.includes(pose.objectId)) return [];
      const approach = pose.approach?.[row.axis as RotaryAxisId];
      if (singleFrame) return [{ target, approach, sign }];
      const origin = turnOriginOf(resolved, pose);
      return origin ? [{ from: origin.from, target, approach, sign, durationMs: origin.durationMs }] : [];
    });

  /** 一根轴一行，右边是「经过」开关 */
  const axisLine = (row: EditRow, align: string, children: ReactNode) => (
    <div key={`${row.key}:${key}:${display}`} className={`flex gap-2 ${align}`}>
      <div className="min-w-0 flex-1">{children}</div>
      {axisAside?.(row.axis)}
    </div>
  );

  const relativeRow = (row: EditRow, index: number) =>
    axisLine(row, "items-start", (
      <RelativeAxisRow
        axis={row.axis}
        label={axisRowLabel(row, rows)}
        unit={row.unit}
        lifts={row.lifts}
        turns={row.turns}
        leaveOnEnter
        resetOnCommit
        disabled={row.values.every((value) => value === undefined)}
        editRef={index === 0 ? store.quickEdit : undefined}
        onCommit={(value) =>
          commit(row.lifts ? ops.lift(value) : row.turns ? ops.turn(row, value) : ops.shift(row, value), blockIds)}
      />
    ));

  const absoluteRow = (row: EditRow, index: number) => {
    const label = axisRowLabel(row, rows);
    if (row.hasPreset) {
      return (
        <div key={row.key} className="flex items-center gap-2 text-body-sm">
          <span className="w-12 shrink-0 text-foreground">{label}</span>
          <span className="text-muted-foreground">含预设，不能设成同一个值</span>
        </div>
      );
    }
    const [first] = row.values;
    const mixed = row.values.some((value) => value !== first);
    const range = intersectAxisRange(row.objectIds.flatMap((id) => context.range(id, row.axis) ?? []));
    // 单台不设定的轴要改，先关掉「经过」
    const passing = first === undefined && !mixed;
    const through = throughOf(row.axis);
    const line = axisLine(row, "items-center", (
      <VirtualAxisRow
        axis={row.axis}
        label={label}
        value={first ?? through ?? 0}
        mixed={mixed || (passing && through === undefined)}
        unit={row.unit}
        min={range.min}
        max={range.max}
        disabled={passing && lone !== null}
        onCommit={(value) => commit(ops.set(row, value), blockIds)}
        editRef={index === 0 ? store.quickEdit : undefined}
      />
    ));
    const turns = row.turns ? turnsOf(row) : [];
    if (turns.length === 0) return line;
    return (
      <div key={`${row.key}:${key}:turn`} className="space-y-1">
        {line}
        <RotaryTurnControl
          label={label}
          items={turns}
          onChange={(change) => commit(ops.turnWay(row, change), blockIds)}
          className="pl-14"
        />
        <TurnReadout turns={turns} />
      </div>
    );
  };

  const speeds = !singleFrame || !setup ? [] : poses.flatMap((pose) => {
    const object = setup.controlledObjects.find((item) => item.id === pose.objectId);
    if (!object) return [];
    const { defaults, limits } = transitionDefaultsFor(object, setup.motors, "v1");
    return [Math.min((moveRatesOf(sequence, pose.objectId, pose.moveRates).v1 ?? defaults).speed, limits.speed)];
  });

  return (
    <>
      <StageCard sequence={sequence} blocks={blocks} edit={edit} order={order} />
      {rows.length > 0 ? (
        <Card>
          {tabs.length > 1 ? (
            <TabBar
              tabs={tabs}
              active={tab}
              onChange={(next) => store.set({ valueTab: next })}
              className={`mx-auto mb-2 h-7 ${tabs.length > 2 ? "w-60" : "w-44"} border-b-0 bg-transparent`}
            />
          ) : null}
          {tab === "shape" ? (
            <ShapeGallery sequence={sequence} blocks={blocks} objectIds={objectIds} edit={edit} />
          ) : (
            <div className="space-y-2">{rows.map(tab === "rel" ? relativeRow : absoluteRow)}</div>
          )}
        </Card>
      ) : null}
      {speeds.length > 0 ? (
        <Card>
          <div className="space-y-1">
            <CardHead title="慢 / 快">
              <Readout>{rangeText(speeds, (speed) => String(Math.round(speed * 10) / 10))} /s</Readout>
            </CardHead>
            <RelativeAdjustmentButtons
              label="速度比例"
              deltas={PERCENTS}
              formatDelta={percentLabel}
              ariaLabelForDelta={(factor) => `速度 ${percentLabel(factor)}`}
              onAdjust={(factor) => commit(ops.rates(factor), blockIds, SPEED_LIMIT_TEXT)}
            />
          </div>
        </Card>
      ) : null}
      {lone ? (
        <Card>
          <CardHead title={singleFrame ? "出发时间" : "时刻"}>
            <ReadoutInput
              label={singleFrame ? "出发时间" : "到达时间"}
              value={lone.atMs / 1000}
              unit="s"
              digits={1}
              onCommit={(seconds) => commit(ops.move(Math.max(0, seconds) * 1000 - lone.atMs), blockIds)}
            />
          </CardHead>
        </Card>
      ) : null}
      {canOrder || canAlign ? (
        <Card>
          {canOrder ? (
            <OrderRow sequence={sequence} blockIds={blockIds} points={points} order={order} edit={edit} departs={singleFrame} />
          ) : null}
          {canAlign ? (
            <div className={`flex items-center gap-1 ${canOrder ? "mt-2" : ""}`}>
              <span className="mr-1 shrink-0 text-body-sm text-muted-foreground">{singleFrame ? "一起走" : "一起到"}</span>
              {(
                [
                  ["最早", { at: "first" }],
                  ["最晚", { at: "last" }],
                  ["游标", { at: "cursor", atMs: cursorMs }],
                ] as const
              ).map(([label, target]) => (
                <button
                  key={label}
                  type="button"
                  aria-label={`${singleFrame ? "一起走" : "一起到"}${label}`}
                  onClick={() => commit(ops.align(target), blockIds)}
                  className="h-7 flex-1 rounded-sm bg-input-background text-body-sm hover:bg-accent focus-visible:outline-ring any-pointer-coarse:h-10"
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}
    </>
  );
};
