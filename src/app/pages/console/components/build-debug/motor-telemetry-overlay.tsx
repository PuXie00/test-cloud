import { useEffect, useMemo, useState } from "react";
import { cn } from "@/app/components/ui/utils";
import type { MotorTagAnchor, MotorTagCell, SlotRect } from "@/app/viz3d";
import { useSceneCoupling } from "@/app/pages/console/3d/use-scene-coupling";
import { useViz3DContext } from "@/app/pages/console/3d/Viz3DProvider";
import { useControlledObjects } from "@/app/pages/console/hooks/use-controlled-objects";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { motorRuntimeStatusFromLive, type MotorRuntimeStatus } from "../monitor-grid/monitor-status";
import { formatMotorPosition } from "../monitor-grid/motor-readouts";
import { formatAxisLabel } from "../right-sidebar/config-wizard/axis-utils";
import { AXIS_TYPE, resolveAxisType } from "../right-sidebar/property-forms/motor-drive-params";
import { useBuildDebugOptional } from "./build-debug-context";
import { TAG_PRIORITY, layoutMotorTags, type MotorTag, type MotorTagBox } from "./motor-tag-layout";
import type { BuildDebugInspection } from "./use-build-inspection";

const EDGE_PX = 6;
/** 顶行格子让出顶栏 */
const TOP_BAR_PX = 44;
/** 牌子离线头的距离；控制页的吊点上可能压着虚轴标签，再让开一点 */
const DEBUG_GAP_PX = 9;
const ALARM_GAP_PX = 14;

const VALUE_CLASS: Record<MotorRuntimeStatus, string> = {
  powerOff: "bg-card/90 text-muted-foreground",
  error: "bg-destructive text-destructive-foreground",
  idle: "bg-card/90 text-foreground",
  moving: "bg-show text-background",
};

const tagArea = ({ left, top, width, height }: SlotRect): SlotRect => {
  const head = top === 0 ? TOP_BAR_PX : EDGE_PX;
  return { left: left + EDGE_PX, top: top + head, width: width - EDGE_PX * 2, height: height - head - EDGE_PX };
};

const near = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
  Math.abs(a.x - b.x) < 0.2 && Math.abs(a.y - b.y) < 0.2;

const sameAnchor = (a: MotorTagAnchor, b: MotorTagAnchor | undefined): boolean =>
  b !== undefined && a.motorId === b.motorId && a.label === b.label && near(a.hoist, b.hoist) && near(a.end, b.end);

const sameCells = (a: readonly MotorTagCell[], b: readonly MotorTagCell[]): boolean =>
  a.length === b.length && a.every(({ rect, anchors }, index) => {
    const other = b[index]!;
    return rect.left === other.rect.left && rect.top === other.rect.top &&
      rect.width === other.rect.width && rect.height === other.rect.height &&
      anchors.length === other.anchors.length &&
      anchors.every((anchor, i) => sameAnchor(anchor, other.anchors[i]));
  });

/**
 * 3D 里的电机牌子，挂在位置线的线头上：左边序号管选中，右边位置管状态。
 * 调试标签里每台都有，单击等于点它的吊点；控制页、动作页的「当前位置」只给报警的那几台写明是吊几。
 */
export const MotorTelemetryOverlay = ({ inspection }: { inspection?: BuildDebugInspection } = {}) => {
  const debugging = useBuildDebugOptional()?.armed ?? false;
  const { alarmedMotorIds } = useSceneCoupling();
  return debugging || alarmedMotorIds.size > 0 ? <MotorTags debugging={debugging} inspection={inspection} /> : null;
};

const MotorTags = ({ debugging, inspection }: { debugging: boolean; inspection: BuildDebugInspection | undefined }) => {
  const engine = useViz3DContext();
  const selectedMotorIds = useBuildDebugOptional()?.selectedMotorIds;
  const { motors } = useProjectStore();
  const { motorSnapshots } = useControlledObjects();
  const unit = useSessionDisplayLengthUnit();
  const [cells, setCells] = useState<MotorTagCell[]>([]);

  // 相机、线头每帧都可能动；没动就沿用上一次的，不重排
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = engine.getMotorTagCells();
      setCells((current) => (sameCells(current, next) ? current : next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [engine]);

  /** 三屏里正在看属性的那台 */
  const inspectedId = inspection?.focus?.kind === "motor" ? inspection.focus.id : null;
  const rotaryIds = useMemo(
    () => new Set(motors.filter((motor) => resolveAxisType(motor.axisType) === AXIS_TYPE.continuous).map(({ id }) => id)),
    [motors],
  );

  const tags = useMemo(() => {
    const snapshotById = new Map(motorSnapshots.map((snapshot) => [String(snapshot.id), snapshot]));
    const boxes: (MotorTagBox & { key: string; tag: MotorTag; status: MotorRuntimeStatus })[] = [];
    for (const [cellIndex, { rect, anchors }] of cells.entries()) {
      const statusById = new Map<string, MotorRuntimeStatus>();
      const tagById = new Map<string, MotorTag>();
      for (const { motorId, objectId, axisIndex, label, hoist, end } of anchors) {
        const snapshot = snapshotById.get(motorId);
        const status = snapshot ? motorRuntimeStatusFromLive(snapshot) : "powerOff";
        if (!debugging && status !== "error") continue;
        statusById.set(motorId, status);
        tagById.set(motorId, {
          motorId, objectId, hoist, end,
          label: debugging ? label : formatAxisLabel(axisIndex),
          value: !debugging ? null
            : !snapshot?.live ? "离线"
              : snapshot.actualPosition === null ? "—"
                // 在动时固定小数位，牌子不会随末位的 0 忽宽忽窄
                : formatMotorPosition(snapshot.actualPosition, rotaryIds.has(snapshot.id), unit, status !== "moving"),
          priority: status === "error" ? TAG_PRIORITY.alarm
            : selectedMotorIds?.has(Number(motorId)) || inspectedId === Number(motorId) ? TAG_PRIORITY.selected
              : status === "moving" ? TAG_PRIORITY.moving
                : TAG_PRIORITY.normal,
        });
      }
      for (const box of layoutMotorTags([...tagById.values()], tagArea(rect), debugging ? DEBUG_GAP_PX : ALARM_GAP_PX)) {
        boxes.push({
          ...box,
          key: `${cellIndex}-${box.motorId}`,
          tag: tagById.get(box.motorId)!,
          status: statusById.get(box.motorId)!,
        });
      }
    }
    return boxes;
  }, [cells, motorSnapshots, debugging, selectedMotorIds, inspectedId, rotaryIds, unit]);

  useEffect(() => {
    if (!debugging) return;
    engine.setPickAreas(tags.map(({ left, top, width, height, motorId }) => (
      { rect: { left, top, width, height }, target: { kind: "motor", id: motorId } })));
    return () => engine.setPickAreas([]);
  }, [engine, debugging, tags]);

  return (
    <div className="pointer-events-none absolute inset-0 z-[12] overflow-hidden">
      {tags.map(({ key, motorId, left, top, width, height, labelWidth, showValue, tag, status }) => {
        const selected = debugging && (selectedMotorIds?.has(Number(motorId)) ?? false);
        const inspected = debugging && inspectedId === Number(motorId);
        return (
          <div
            key={key}
            data-motor-tag={motorId}
            className={cn(
              "absolute flex overflow-hidden rounded-[3px] font-mono text-[12px] leading-5 tabular-nums shadow-sm",
              inspected ? "ring-2 ring-foreground" : selected && "ring-2 ring-primary",
            )}
            style={{ left, top, width, height }}
          >
            <span
              className={cn(
                "shrink-0 text-center font-semibold",
                selected ? "bg-primary text-primary-foreground"
                  : !showValue && status === "error" ? VALUE_CLASS.error : "bg-accent text-foreground",
              )}
              style={{ width: labelWidth }}
            >
              {tag.label}
            </span>
            {showValue && <span className={cn("flex-1 text-center", VALUE_CLASS[status])}>{tag.value}</span>}
          </div>
        );
      })}
    </div>
  );
};
