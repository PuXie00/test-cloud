import { useState } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { RelativeAxisRow } from "../../relative-axis-row";
import { resolveEnabledAxes } from "../motion-profile/motion-profile-status";
import { formatQuantity } from "../motion-profile/quantity-format";
import type { PoseAxisWrite } from "../sequence-ops";
import type { ControlledObject } from "../timeline/timeline-data";
import {
  AXIS_MODE_TABS, axisRowsOf, intersectAxisRange, virtualAxisStep, type AxisEditMode,
} from "../virtual-axis-edit";

/** 在 3D 里拖着手柄试调的值：按动作种类分行，填绝对值或加减，确认以后才写成位姿 */
export const PreviewAxesEditor = ({ values, getTimelineObject, onWrite }: {
  values: ReadonlyMap<number, VirtualAxisValues>;
  getTimelineObject: (id: number) => ControlledObject | undefined;
  onWrite: (write: PoseAxisWrite) => void;
}) => {
  const [mode, setMode] = useState<AxisEditMode>("abs");
  const display = useSessionDisplayLengthUnit();
  const targets = [...values].map(([objectId, axes]) => ({ objectId, axes, object: getTimelineObject(objectId) }));
  const rows = axisRowsOf(
    targets.map(({ objectId, axes, object }) => ({
      objectId,
      enabledAxes: resolveEnabledAxes(object?.enabledAxes ?? []).filter((axis) => axes[axis] !== undefined),
      controlType: object?.controlType,
      liftSign: object?.liftSign,
    })),
  );

  return (
    <div className="space-y-3">
      <TabBar
        tabs={AXIS_MODE_TABS}
        active={mode}
        onChange={setMode}
        className="mx-auto h-7 w-44 border-b-0 bg-transparent"
      />
      {rows.map((row) => {
        const own = targets.filter(({ objectId }) => row.objectIds.includes(objectId));
        const shown = own.map(({ axes }) => axes[row.axis]!);
        const first = shown[0]!;
        const mixed = shown.some((value) => value !== first);
        const title = own.length === targets.length ? row.label : `${row.label} ${own.length} 台`;
        const range = intersectAxisRange(own.flatMap(({ object }) => object?.rangeByAxis?.[row.axis] ?? []));
        const write = { axis: row.axis, objectIds: row.objectIds };
        const readout = (
          <span aria-label={`${title} 预览值`} className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
            {mixed ? "—" : formatQuantity(first, row.unit, display)}
          </span>
        );
        if (mode === "rel") {
          return (
            <RelativeAxisRow
              key={`${row.key}:${display}`}
              axis={row.axis}
              unit={row.unit}
              title={title}
              aside={readout}
              lifts={row.lifts}
              resetOnCommit
              onCommit={(value) => onWrite({ ...write, mode: row.lifts ? "lift" : "rel", value })}
            />
          );
        }
        return (
          <div key={row.key} className="space-y-1">
            <p className="text-body-sm text-foreground">{title}</p>
            <UnitAwareNumericInput
              aria-label={title}
              value={mixed ? 0 : first}
              mixed={mixed}
              unit={row.unit}
              step={virtualAxisStep(row.axis)}
              precision={1}
              min={range.min}
              max={range.max}
              onChange={(value) => onWrite({ ...write, mode: "abs", value })}
              className="w-full border border-border"
            />
          </div>
        );
      })}
    </div>
  );
};
