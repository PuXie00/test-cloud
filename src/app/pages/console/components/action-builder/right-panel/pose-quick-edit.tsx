import { useMemo, useState, type ReactNode } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { resolvePreset } from "@/app/project/action-sequence/preset-registry";
import { uncontrolledAxesOf, type ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { moveRatesOf } from "@/app/project/action-sequence/single-frame";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { transitionDefaultsFor } from "@/app/project/action-sequence/transition-defaults";
import type { ActionSequenceConfig, DynamicPresetBlock, PoseBlock, StaticPresetBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import {
  getDisplayLengthFamilyUnit, resolveDisplayPrecision, toDisplayLengthValue,
} from "@/app/project/display-length-units";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { RelativeAdjustmentButtons } from "../../relative-adjustment-buttons";
import { RelativeAxisRow } from "../../relative-axis-row";
import { blockStartMs } from "../batch-ops";
import { SPEED_LIMIT_TEXT } from "../batch-result-toast";
import { formatQuantityValue } from "../motion-profile/quantity-format";
import { percentLabel } from "../pose-edit-ops";
import { batchKey, usePoseEdit, usePoseEditStore } from "../pose-edit-store";
import { detectOrder } from "../stage-points";
import { formatTime } from "../timeline/timeline-data";
import { blockObjectIds } from "../timeline/timeline-snap";
import { useActionBuilder } from "../use-action-builder";
import { useBatchEdit } from "../use-batch-edit";
import { useProjectSetup } from "../use-project-setup";
import { intersectAxisRange, virtualAxisStep, type AxisRow } from "../virtual-axis-edit";
import { OrderRow } from "./order-row";
import { ReadoutInput } from "./readout-input";
import { ShapeGallery } from "./shape-gallery";
import { StageCard } from "./stage-card";

export type EditableBlock = PoseBlock | StaticPresetBlock | DynamicPresetBlock;
export const isEditableBlock = (block: TimelineBlock): block is EditableBlock =>
  block.kind === "pose" || block.kind === "static-preset" || block.kind === "dynamic-preset";

type Mode = "rel" | "abs" | "amount" | "shape";
const MODES: readonly { id: Mode; label: string }[] = [
  { id: "rel", label: "相对" },
  { id: "abs", label: "绝对" },
  { id: "amount", label: "幅度" },
  { id: "shape", label: "造型" },
];

const PERCENTS = [0.5, 0.7, 0.8, 0.9, 1.1, 1.25] as const;
const LATER_SECONDS = [-1, -0.5, -0.1, 0.1, 0.5, 1] as const;

type EditRow = AxisRow & {
  /** 选中的块在这根轴上的值；undefined 是不设定（经过） */
  values: (number | undefined)[];
  /** 升降换成离台多高 */
  heights: number[];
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

  const blockIds = blocks.map((block) => block.id);
  const key = batchKey(blockIds);
  // 换了选中就回到相对：最常用，也不会误把一批设成同一个值
  const [chosen, setChosen] = useState<{ key: string; mode: Mode } | null>(null);
  const mode = chosen?.key === key ? chosen.mode : "rel";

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
        heights: row.lifts
          ? own.flatMap(({ value, objectId }) =>
              value === undefined ? [] : [context.baseHeight(objectId) + context.liftSign(objectId)! * value])
          : [],
        hasPreset: own.some((item) => item.preset),
      }];
    });
  }, [blocks, objectIds, rowsOf, context]);

  const atMsOf = useMemo(
    () => new Map(blocks.flatMap((block) => blockObjectIds(block).map((id) => [id, blockStartMs(block)] as const))),
    [blocks],
  );
  const points = objectIds.flatMap((id) => pointOf(id) ?? []);
  const order = onePerObject ? detectOrder(points, atMsOf, drawn?.key === key ? drawn.order : null) : null;
  const wave = blocks.length === 1 && blocks[0]!.kind === "dynamic-preset" && blocks[0]!.presetId === "dynamic-wave";
  const canOrder = points.length > 2 && ((onePerObject && poses.length === blocks.length) || wave);
  const canShape = poses.length === blocks.length && onePerObject && rows.some((row) => row.lifts);
  const canTravel =
    !singleFrame && poses.length === blocks.length && onePerObject &&
    poses.some((pose) => resolved.posesByObject.get(pose.objectId)?.some((point) => point.atMs < pose.atMs));

  // 只选一台时，不设定的轴写出这一帧经过哪里；整条动作都不控制的轴没有值
  const lone = blocks.length === 1 && blocks[0]!.kind === "pose" ? blocks[0]! : null;
  const throughOf = (axis: VirtualAxisId): number | undefined =>
    !lone || uncontrolledAxesOf(resolved, lone.objectId).includes(axis)
      ? undefined
      : resolved.poses.find((point) => point.sourceBlockId === lone.id)?.pose[axis];

  const titleOf = (row: AxisRow) =>
    row.objectIds.length === objectIds.length ? row.label : `${row.label} ${row.objectIds.length} 台`;
  const unitOf = (row: AxisRow) => getDisplayLengthFamilyUnit(row.unit, display);
  const valueText = (row: EditRow) => {
    const set = row.values.filter((value): value is number => value !== undefined);
    if (set.length === 0) {
      const through = throughOf(row.axis);
      if (through !== undefined) set.push(through);
      else return lone ? "—" : singleFrame ? "不动" : "经过";
    }
    return `${rangeText(set, (value) => formatQuantityValue(value, row.unit, display))} ${unitOf(row)}`;
  };
  const asideOf = (row: EditRow) => (
    <span className="flex shrink-0 items-center gap-2">
      <Readout>{valueText(row)}</Readout>
      {axisAside?.(row.axis)}
    </span>
  );

  const relativeRow = (row: EditRow, index: number) => (
    <RelativeAxisRow
      key={`${row.key}:${key}:${display}`}
      axis={row.axis}
      unit={row.unit}
      title={titleOf(row)}
      aside={asideOf(row)}
      lifts={row.lifts}
      leaveOnEnter
      resetOnCommit
      disabled={row.values.every((value) => value === undefined)}
      editRef={index === 0 ? store.quickEdit : undefined}
      onCommit={(value) => commit(row.lifts ? ops.lift(value) : ops.shift(row, value), blockIds)}
    />
  );

  const absoluteRow = (row: EditRow, index: number) => {
    const [first] = row.values;
    const mixed = row.values.some((value) => value !== first);
    const range = intersectAxisRange(row.objectIds.flatMap((id) => context.range(id, row.axis) ?? []));
    // 单台不设定的轴要改，先关掉「经过」
    const passing = first === undefined && !mixed;
    const through = throughOf(row.axis);
    return (
      <div key={`${row.key}:${key}`} className="space-y-1">
        <CardHead title={titleOf(row)}>{asideOf(row)}</CardHead>
        {row.hasPreset ? (
          <p className="text-body-sm text-muted-foreground">含预设，不能设成同一个值</p>
        ) : (
          <UnitAwareNumericInput
            aria-label={titleOf(row)}
            value={first ?? through ?? 0}
            mixed={mixed || (passing && through === undefined)}
            unit={row.unit}
            step={virtualAxisStep(row.axis)}
            precision={1}
            min={range.min}
            max={range.max}
            disabled={passing && lone !== null}
            onCommit={(value) => commit(ops.set(row, value), blockIds)}
            editRef={index === 0 ? store.quickEdit : undefined}
            className="w-full border border-border"
          />
        )}
      </div>
    );
  };

  const percentRow = ({ title, label = title, value, unit, digits, disabled, typed = false, onScale }: {
    title: string;
    label?: string;
    value: number;
    unit: string;
    digits: number;
    disabled?: boolean;
    /** 直接敲数字填进这一行 */
    typed?: boolean;
    onScale: (factor: number) => void;
  }) => (
    <div key={title} className="space-y-1">
      <CardHead title={title}>
        <ReadoutInput
          label={label}
          value={value}
          unit={unit}
          digits={digits}
          disabled={disabled}
          onCommit={(next) => onScale(next / value)}
          editRef={typed ? store.quickEdit : undefined}
        />
      </CardHead>
      <RelativeAdjustmentButtons
        label={`${label} 比例`}
        deltas={PERCENTS}
        formatDelta={percentLabel}
        ariaLabelForDelta={(factor) => `${label} ${percentLabel(factor)}`}
        disabled={disabled}
        onAdjust={onScale}
      />
    </div>
  );

  const amountRows = rows.flatMap((row) => {
    if (row.lifts) {
      if (row.objectIds.length < 2) return [];
      const spread = Math.max(...row.heights) - Math.min(...row.heights);
      return [percentRow({
        title: row.objectIds.length === objectIds.length ? "高低差" : `高低差 ${row.objectIds.length} 台`,
        value: toDisplayLengthValue(spread, display), unit: unitOf(row), digits: resolveDisplayPrecision(0, display),
        disabled: !(spread > 0), typed: row === rows[0],
        onScale: (factor) => commit(ops.spread(factor), blockIds),
      })];
    }
    const largest = Math.max(...row.values.map((value) => Math.abs(value ?? 0)));
    return [percentRow({
      title: titleOf(row), value: largest, unit: unitOf(row), digits: 1, disabled: largest === 0, typed: row === rows[0],
      onScale: (factor) => commit(ops.angles(row, factor), blockIds),
    })];
  });

  const speeds = !singleFrame || !setup ? [] : poses.flatMap((pose) => {
    const object = setup.controlledObjects.find((item) => item.id === pose.objectId);
    if (!object) return [];
    const { defaults, limits } = transitionDefaultsFor(object, setup.motors, "v1");
    return [Math.min((moveRatesOf(sequence, pose.objectId, pose.moveRates).v1 ?? defaults).speed, limits.speed)];
  });

  const starts = blocks.map(blockStartMs);

  return (
    <>
      <StageCard sequence={sequence} blocks={blocks} edit={edit} order={order} />
      {rows.length > 0 ? (
        <Card>
          <TabBar
            tabs={canShape ? MODES : MODES.filter((item) => item.id !== "shape")}
            active={mode}
            onChange={(next) => setChosen({ key, mode: next })}
            className="mx-auto mb-2 h-7 w-60 border-b-0 bg-transparent"
          />
          {mode === "shape" ? (
            <ShapeGallery sequence={sequence} blocks={blocks} objectIds={objectIds} edit={edit} />
          ) : (
            <div className="space-y-3">
              {mode === "rel" ? rows.map(relativeRow) : mode === "abs" ? rows.map(absoluteRow) : amountRows}
              {mode === "amount" && canTravel
                ? percentRow({
                    title: "离前一下", value: 100, unit: "%", digits: 0,
                    onScale: (factor) => commit(ops.travel(factor), blockIds),
                  })
                : null}
            </div>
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
      <Card>
        <div className="space-y-1">
          <CardHead title="早 / 晚">
            {lone ? (
              <ReadoutInput
                label={singleFrame ? "出发时间" : "到达时间"}
                value={lone.atMs / 1000}
                unit="s"
                digits={1}
                onCommit={(seconds) => commit(ops.move(Math.max(0, seconds) * 1000 - lone.atMs), blockIds)}
              />
            ) : (
              <Readout>{rangeText(starts, formatTime)} s</Readout>
            )}
          </CardHead>
          <RelativeAdjustmentButtons
            label="早晚"
            deltas={LATER_SECONDS}
            formatDelta={(seconds) => (seconds < 0 ? `← ${-seconds}` : `${seconds} →`)}
            ariaLabelForDelta={(seconds) => (seconds < 0 ? `早 ${-seconds} 秒` : `晚 ${seconds} 秒`)}
            onAdjust={(seconds) => commit(ops.move(seconds * 1000), blockIds)}
          />
        </div>
        {canOrder ? (
          <OrderRow sequence={sequence} blockIds={blockIds} points={points} order={order} edit={edit} departs={singleFrame} />
        ) : null}
        {onePerObject && blocks.length > 1 ? (
          <div className="mt-2 flex items-center gap-1">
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
    </>
  );
};
