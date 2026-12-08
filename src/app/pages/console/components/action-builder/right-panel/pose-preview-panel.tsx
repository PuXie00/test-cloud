import { PanelHeader } from "@/app/components/ics/panel-header";
import { TabBar } from "@/app/components/ics/tab-bar";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { useState } from "react";
import { RelativeAxisRow } from "../../relative-axis-row";
import { formatQuantity } from "../motion-profile/quantity-format";
import type { PoseAxisWrite } from "../sequence-ops";
import { formatDurationSeconds, VIRTUAL_AXIS_IDS, type ControlledObject } from "../timeline/timeline-data";
import { getVirtualAxisCanonicalUnit } from "../virtual-axis-display";
import { AXIS_MODE_TABS, intersectAxisRange, virtualAxisLabel, virtualAxisStep, type AxisEditMode } from "../virtual-axis-edit";
import { VirtualAxisRow } from "../virtual-axis-row";

export const AddPreviewPoseButton = ({ onAddPose, disabled }: {
  onAddPose: () => void;
  disabled?: boolean;
}) => (
  <div className="shrink-0 bg-background px-3 pb-3">
    <button
      type="button"
      className="h-10 w-full rounded-sm bg-primary text-body-sm font-semibold text-primary-foreground focus-visible:outline-ring disabled:opacity-40"
      disabled={disabled}
      onClick={onAddPose}
    >
      添加位姿
    </button>
  </div>
);

export const PosePreviewPanel = ({
  atMs,
  values,
  getTimelineObject,
  onWrite,
  onAddPose,
}: {
  atMs: number;
  values: ReadonlyMap<number, VirtualAxisValues>;
  getTimelineObject: (id: number) => ControlledObject | undefined;
  onWrite: (write: PoseAxisWrite) => void;
  onAddPose: () => void;
}) => {
  const [mode, setMode] = useState<AxisEditMode>("abs");
  const display = useSessionDisplayLengthUnit();
  const targets = [...values].map(([id, axes]) => ({ id, axes, object: getTimelineObject(id) }));
  const modelNames = targets.map(({ id, object }) => object?.name ?? `物体 ${id}`).join("、");

  return (
    <section aria-label="虚轴试调" className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="虚轴试调"
        extra={<span className="font-mono text-mono-sm tabular-nums text-muted-foreground">{formatDurationSeconds(atMs)}</span>}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-background p-3">
        <p className="break-words text-body-sm text-muted-foreground">{modelNames}</p>
        <TabBar
          tabs={AXIS_MODE_TABS}
          active={mode}
          onChange={setMode}
          className="mx-auto h-7 w-44 border-b-0 bg-transparent"
        />
        {VIRTUAL_AXIS_IDS.map((axis) => {
          const participants = targets.flatMap(({ axes, object }) => {
            const value = axes[axis];
            if (value === undefined || (object?.enabledAxes && !object.enabledAxes.includes(axis))) return [];
            return [{ value, unit: getVirtualAxisCanonicalUnit(axis, object?.controlType), range: object?.rangeByAxis?.[axis] }];
          });
          const first = participants[0];
          if (!first) return null;
          const sameValue = participants.every(({ value }) => value === first.value);
          const unit = participants.every((item) => item.unit === first.unit) ? first.unit : undefined;
          const range = intersectAxisRange(participants.flatMap(({ range }) => range ? [range] : []));
          const label = virtualAxisLabel(axis);

          if (mode === "abs") {
            return (
              <VirtualAxisRow
                key={axis}
                axis={axis}
                value={sameValue ? first.value : 0}
                mixed={!sameValue}
                unit={unit}
                min={range.min}
                max={range.max}
                onChange={(value) => onWrite({ mode, axis, value })}
              />
            );
          }

          return (
            <div key={axis} className="space-y-1">
              <p aria-label={`${label} 预览值`} className="pl-14 text-body-sm text-muted-foreground">
                预览值{" "}
                <span className="font-mono tabular-nums">
                  {sameValue && unit ? formatQuantity(first.value, unit, display) : "—"}
                </span>
              </p>
              <RelativeAxisRow
                key={display}
                label={label}
                unit={unit}
                step={virtualAxisStep(axis)}
                resetOnCommit
                onCommit={(value) => onWrite({ mode, axis, value })}
              />
            </div>
          );
        })}
      </div>
      <AddPreviewPoseButton disabled={values.size === 0} onAddPose={onAddPose} />
    </section>
  );
};
