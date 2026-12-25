import { useContext } from "react";
import { RotateCcw } from "lucide-react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { cn } from "@/app/components/ui/utils";
import { isAxisSet } from "@/app/project/action-sequence/keyframe-pose";
import { moveRatesOf } from "@/app/project/action-sequence/single-frame";
import { transitionDefaultsFor } from "@/app/project/action-sequence/transition-defaults";
import type { ActionSequenceConfig, MoveRates, PoseBlock } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { ProjectContext } from "@/app/project/project-provider";
import { useSingleFrameEstimate } from "../../../hooks/use-single-frame-estimate";
import { formatQuantity } from "../motion-profile/quantity-format";
import { formatDurationSeconds } from "../timeline/timeline-data";
import { getVirtualAxisCanonicalUnit } from "../virtual-axis-display";
import { virtualAxisLabel } from "../virtual-axis-edit";
import { useActionBuilder } from "../use-action-builder";

const fields = [
  { key: "speed", label: "速度", suffix: "/s" },
  { key: "acceleration", label: "加减速度", suffix: "/s²" },
] as const;

/** 单帧：各轴走到起始帧用的速度、加减速度，没填用搭建默认值；再按设备现在的位置写出要走多久 */
export const SingleFrameRates = ({ sequence, block }: { sequence: ActionSequenceConfig; block: PoseBlock }) => {
  const setup = useContext(ProjectContext)?.currentProject?.document?.setup;
  const { getTimelineObject, handleMoveRatesChange } = useActionBuilder();
  const display = useSessionDisplayLengthUnit();
  const estimate = useSingleFrameEstimate(sequence);
  const object = setup?.controlledObjects.find((item) => item.id === block.objectId);
  if (!setup || !object) return null;
  const controlType = getTimelineObject(block.objectId)?.controlType;
  const axes = object.enabledVirtualAxes.filter((axis) => isAxisSet(block.pose, axis));
  const departure = estimate?.status === "ready" ? estimate.run.departures.find((item) => item.objectId === object.id)
    : estimate?.status === "in-place" ? estimate.departures.find((item) => item.objectId === object.id)
    : undefined;

  const current = moveRatesOf(sequence, block.objectId, block.moveRates);
  const commit = (axis: VirtualAxisId, rates: MoveRates | undefined) => {
    const { [axis]: _previous, ...others } = current;
    handleMoveRatesChange(block.id, rates ? { ...others, [axis]: rates } : others);
  };

  return (
    <section aria-label="走到位姿" className="mt-3 space-y-3">
      {axes.map((axis) => {
        const { defaults, limits } = transitionDefaultsFor(object, setup.motors, axis);
        const saved = current[axis];
        const source = saved ?? defaults;
        const value = {
          speed: Math.min(source.speed, limits.speed),
          acceleration: Math.min(source.acceleration, limits.acceleration),
        };
        // 搭建参数后来调低了：照着现在的上限走
        const capped = source.speed > value.speed || source.acceleration > value.acceleration;
        const unavailable = !(value.speed >= 0.1 && value.acceleration >= 0.1);
        const unit = getVirtualAxisCanonicalUnit(axis, controlType);
        const prefix = axes.length > 1 ? `${virtualAxisLabel(axis)} ` : "";
        return (
          <div key={axis} role="group" aria-label={`${prefix}速度设置`} className="space-y-1.5">
            <div className="flex h-7 items-center gap-2 text-body-sm">
              {prefix ? <span className="text-foreground">{prefix}</span> : null}
              <span className={cn("flex-1", unavailable || capped ? "text-warning" : saved ? "text-primary" : "text-muted-foreground")}>
                {unavailable ? "运动参数不完整" : capped ? "已按上限" : saved ? "自定义" : "搭建默认"}
              </span>
              {saved ? (
                <button type="button" aria-label={`${prefix}改回搭建默认值`} title="改回搭建默认值" onClick={() => commit(axis, undefined)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground">
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            {fields.map(({ key, label, suffix }) => (
              <div key={key} className="flex items-center gap-2" title={`上限 ${formatQuantity(limits[key], unit + suffix, display)}`}>
                <span className="w-14 shrink-0 text-body-sm text-muted-foreground">{label}</span>
                <UnitAwareNumericInput
                  aria-label={`${prefix}${label}`}
                  value={value[key]}
                  unit={unit + suffix}
                  step={0.1}
                  precision={1}
                  min={0.1}
                  max={limits[key]}
                  disabled={unavailable}
                  className="min-w-0 flex-1 border border-border"
                  onCommit={(next) => {
                    if (next !== value[key]) commit(axis, { ...value, [key]: next });
                  }}
                />
              </div>
            ))}
          </div>
        );
      })}
      <p className={cn("text-body-sm", estimate?.status === "error" ? "text-warning" : "text-muted-foreground")}>
        {estimate?.status === "error" ? estimate.message
          : departure?.inPlace ? "现在已在这个位置"
          : departure ? <>按现在的位置约 <span className="font-mono tabular-nums text-foreground">{formatDurationSeconds(departure.arriveMs - departure.departMs)}</span></>
          : null}
      </p>
    </section>
  );
};
