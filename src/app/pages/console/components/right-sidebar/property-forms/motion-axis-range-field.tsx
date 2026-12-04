import { UnitAwareNumericRangeInput } from "@/app/components/ics/unit-aware-numeric-range-input";
import type { MotionAxisKind, MotionAxisParams } from "@/app/project/configuration-types";
import { clampStroke, type StrokeLimits } from "@/app/project/stroke-limits";
import { virtualAxisForMotionKind } from "@/app/project/virtual-axis-mapping";
import type { SetupMotionRangePreview, Viz3DEngine } from "@/app/viz3d";
import { MOTION_AXIS_FIELD_DEFINITIONS } from "../config-wizard/config-descriptors";
import { AXIS_RANGE_CONFIG } from "./motion-axis-range";
import { MotionRangePreviewButton } from "./motion-range-preview-button";

type MotionAxisRangeFieldProps = {
  axis: MotionAxisKind;
  value: MotionAxisParams;
  onChange: (value: MotionAxisParams) => void;
  /** 该物体类型的行程范围（每种类型不同）；没有时不限 */
  limits?: StrokeLimits;
  preview?: {
    engine: Pick<Viz3DEngine, "setSetupMotionRangePreview">;
    objectId: string;
    swingRange?: SetupMotionRangePreview["swingRange"];
  };
};

export const MotionAxisRangeField = ({ axis, value, onChange, limits, preview }: MotionAxisRangeFieldProps) => {
  const rangeConfig = AXIS_RANGE_CONFIG[axis];
  const rangeFieldSpec = MOTION_AXIS_FIELD_DEFINITIONS[axis].find(
    (field) => field.key === rangeConfig.specKey,
  );
  if (!rangeFieldSpec) return null;
  const { minKey, maxKey } = rangeConfig;
  const range = { min: value[minKey], max: value[maxKey] };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <span className="text-body-sm text-muted-foreground">{rangeConfig.label}</span>
        {preview ? (
          <MotionRangePreviewButton
            engine={preview.engine}
            label={rangeConfig.label}
            requests={[{
              objectId: preview.objectId,
              axis: virtualAxisForMotionKind(axis),
              ...range,
              ...(preview.swingRange ? { swingRange: preview.swingRange } : {}),
            }]}
          />
        ) : null}
      </div>
      <UnitAwareNumericRangeInput
        value={range}
        onChange={(next) =>
          onChange(
            clampStroke(
              {
                ...value,
                [minKey]: next.min,
                [maxKey]: next.max,
              },
              limits,
            ),
          )
        }
        min={limits?.minStroke.min}
        minCeiling={limits?.minStroke.max}
        maxFloor={limits?.maxStroke.min}
        max={limits?.maxStroke.max}
        unit={rangeFieldSpec.unit}
        step={limits?.maxStrokeMultiple ?? rangeFieldSpec.step ?? 1}
        precision={rangeFieldSpec.precision ?? 1}
        minAriaLabel={rangeConfig.minAriaLabel}
        maxAriaLabel={rangeConfig.maxAriaLabel}
      />
    </div>
  );
};
