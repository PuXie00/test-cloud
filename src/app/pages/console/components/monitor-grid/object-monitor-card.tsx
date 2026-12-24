import type { KeyboardEvent, MouseEvent } from "react";
import { Bell, ChevronRight } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { ControlledObject } from "../right-sidebar/config-wizard/config-wizard-types";
import type { ControlledObjectSnapshot } from "./monitor-data";
import { formatMonitorDimension } from "./monitor-display";
import { formatHpyLines } from "./monitor-format";
import type { UncoupledMotors } from "./motor-monitor-rows";
import { motorSpread, resolveObjectHeight } from "./object-height";
import { ObjectHeightGauge } from "./object-height-gauge";
import { ObjectStatusBadge, objectStatusCardBorderClass } from "./object-status-badge";

export const MONITOR_CARD_SIZE = 120;

const READING_CLASS = "mt-auto font-mono text-mono-sm tabular-nums text-muted-foreground";

type ObjectMonitorCardProps = {
  snapshot: ControlledObjectSnapshot;
  object: Pick<ControlledObject, "color" | "controlType" | "modelRunDirection" | "motionParams">;
  /** 电机还分着时给；已耦合的看整体读数 */
  uncoupledMotors?: UncoupledMotors;
  isSelected: boolean;
  onSelect: (event: MouseEvent | KeyboardEvent) => void;
  /** 去看这个物体的每台电机 */
  onShowMotors: () => void;
  onDoubleClick?: () => void;
  onAlarmClick?: () => void;
};

export const ObjectMonitorCard = ({
  snapshot,
  object,
  uncoupledMotors,
  isSelected,
  onSelect,
  onShowMotors,
  onDoubleClick,
  onAlarmClick,
}: ObjectMonitorCardProps) => {
  const displayUnit = useSessionDisplayLengthUnit();
  const { descriptor, positions } = snapshot;
  const hUnit = descriptor.dimensions[0]?.unit ?? "mm";
  const hasAlarm = descriptor.status === "alarm" || descriptor.status === "warning";
  const height = resolveObjectHeight(object, positions?.h, uncoupledMotors?.positions ?? null);
  const readings = formatHpyLines(positions, displayUnit, hUnit);

  return (
    <div
      role="button"
      aria-pressed={isSelected}
      tabIndex={0}
      onClick={(event) => onSelect(event)}
      onDoubleClick={onDoubleClick}
      onKeyDown={(event) => {
        // 焦点在卡片里的按钮上时，回车归按钮
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(event);
        }
      }}
      style={{ width: MONITOR_CARD_SIZE, height: MONITOR_CARD_SIZE }}
      className={cn(
        "flex shrink-0 gap-1.5 overflow-hidden rounded-md border bg-card transition-colors",
        objectStatusCardBorderClass[descriptor.status],
        isSelected && "ring-1 ring-primary",
      )}
    >
      <ObjectHeightGauge color={object.color} height={height} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 py-1.5 pr-1.5">
        <div className="flex min-h-0 items-start gap-1.5">
          <span className="min-w-0 flex-1 truncate text-body-sm font-semibold leading-tight text-foreground">
            {descriptor.name}
          </span>
          {hasAlarm && (
            <button
              type="button"
              aria-label="查看报警"
              onClick={(event) => {
                event.stopPropagation();
                onAlarmClick?.();
              }}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-warning hover:bg-accent"
            >
              <Bell className="h-3 w-3" />
            </button>
          )}
        </div>

        <ObjectStatusBadge
          status={descriptor.status}
          modelStatus={snapshot.modelStatus}
          className="w-fit"
        />

        {uncoupledMotors ? (
          <button
            type="button"
            aria-label={`查看 ${descriptor.name} 的 ${uncoupledMotors.count} 台电机`}
            onClick={(event) => {
              event.stopPropagation();
              onShowMotors();
            }}
            className={cn(
              READING_CLASS,
              "-mx-1.5 -mb-1.5 px-1.5 pb-1.5 pt-1 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            )}
          >
            <UncoupledReading motors={uncoupledMotors} vertical={height.kind !== "none"} unit={hUnit} />
            <span className="flex items-center">
              {uncoupledMotors.count} 台电机
              <ChevronRight className="size-3 shrink-0" aria-hidden />
            </span>
          </button>
        ) : (
          <span className={READING_CLASS}>
            <span className="block text-foreground">{readings.h}</span>
            {readings.angles}
          </span>
        )}
      </div>
    </div>
  );
};

/** 电机还分着时没有整体位置：一台直接写它在哪，多台写最高和最低差多少（转台没有高低，不写） */
const UncoupledReading = ({ motors, vertical, unit }: { motors: UncoupledMotors; vertical: boolean; unit: string }) => {
  const displayUnit = useSessionDisplayLengthUnit();
  if (motors.count === 1) {
    const [position] = motors.positions;
    return (
      <span className="block text-foreground">
        {position === undefined ? "—" : formatMonitorDimension(position, unit, displayUnit)}
      </span>
    );
  }
  if (!vertical) return null;
  const spread = motorSpread(motors.positions);
  return (
    <span className="block text-foreground">
      高低差 {spread === null ? "—" : formatMonitorDimension(spread, unit, displayUnit, { canonicalPrecision: 0 })}
    </span>
  );
};
