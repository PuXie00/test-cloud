import type { Ref } from "react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { virtualAxisLabel, virtualAxisStep } from "./virtual-axis-edit";

/** 一行虚轴输入：动作页位姿编辑和手动控制页「维度控制」共用 */
export const VirtualAxisRow = ({
  axis,
  label = virtualAxisLabel(axis),
  value,
  mixed = false,
  unit,
  min,
  max,
  disabled,
  onChange,
  onCommit,
  editRef,
}: {
  axis: VirtualAxisId;
  /** 不写时叫虚轴几 */
  label?: string;
  value: number;
  /** 多选时各物体的值不一致，输入区显示 -- */
  mixed?: boolean;
  /** 各物体单位不一致时不传 */
  unit?: string;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange?: (value: number) => void;
  onCommit?: (value: number) => void;
  /** 给外面直接进入键入；改不了时返回 false */
  editRef?: Ref<() => boolean>;
}) => (
  <div className="flex items-center gap-2">
    <span className="w-12 shrink-0 text-body-sm text-foreground">{label}</span>
    <UnitAwareNumericInput
      aria-label={label}
      value={value}
      mixed={mixed}
      unit={unit}
      step={virtualAxisStep(axis)}
      precision={1}
      min={min}
      max={max}
      disabled={disabled}
      onChange={onChange}
      onCommit={onCommit}
      editRef={editRef}
      className="w-full border-border border"
    />
  </div>
);
