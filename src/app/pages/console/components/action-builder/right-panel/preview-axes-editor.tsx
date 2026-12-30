import { useState } from "react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { wrapTurn } from "@/app/project/rotary-travel";
import { RelativeAxisRow } from "../../relative-axis-row";
import { resolveEnabledAxes } from "../motion-profile/motion-profile-status";
import type { PoseAxisWrite } from "../sequence-ops";
import type { ControlledObject } from "../timeline/timeline-data";
import { AXIS_MODE_TABS, axisRowLabel, axisRowsOf, intersectAxisRange, type AxisEditMode } from "../virtual-axis-edit";
import { VirtualAxisRow } from "../virtual-axis-row";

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
    <div className="space-y-2">
      <TabBar
        tabs={AXIS_MODE_TABS}
        active={mode}
        onChange={setMode}
        className="mx-auto h-7 w-44 border-b-0 bg-transparent"
      />
      {rows.map((row) => {
        const own = targets.filter(({ objectId }) => row.objectIds.includes(objectId));
        const shown = own.map(({ axes }) => row.turns ? wrapTurn(axes[row.axis]!) : axes[row.axis]!);
        const first = shown[0]!;
        const mixed = shown.some((value) => value !== first);
        const label = axisRowLabel(row, rows);
        const write = { axis: row.axis, objectIds: row.objectIds };
        if (mode === "rel") {
          return (
            <RelativeAxisRow
              key={`${row.key}:${display}`}
              axis={row.axis}
              label={label}
              unit={row.unit}
              lifts={row.lifts}
              turns={row.turns}
              resetOnCommit
              onCommit={(value) => onWrite({ ...write, mode: row.lifts ? "lift" : row.turns ? "turn" : "rel", value })}
            />
          );
        }
        const range = intersectAxisRange(own.flatMap(({ object }) => object?.rangeByAxis?.[row.axis] ?? []));
        return (
          <VirtualAxisRow
            key={row.key}
            axis={row.axis}
            label={label}
            value={mixed ? 0 : first}
            mixed={mixed}
            unit={row.unit}
            min={range.min}
            max={range.max}
            onChange={(value) => onWrite({ ...write, mode: "abs", value })}
          />
        );
      })}
    </div>
  );
};
