import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { DIMENSION_KEY_TO_VIRTUAL_AXIS } from "@/app/project/manual-jog";
import { motionAxisIdForVirtualAxis } from "@/app/project/virtual-axis-mapping";
import type { ControlledObjectSnapshot } from "../../monitor-grid/monitor-data";
import { formatMonitorDimension } from "../../monitor-grid/monitor-display";

type DetailModelInfoProps = { snapshot: ControlledObjectSnapshot };

export const DetailModelInfo = ({ snapshot }: DetailModelInfoProps) => {
  const displayUnit = useSessionDisplayLengthUnit();

  return (
    <section className="space-y-1 px-3 py-3">
      <div className="text-label-caps text-muted-foreground">模型信息</div>
      {snapshot.descriptor.dimensions.map((dim) => {
        const axis = DIMENSION_KEY_TO_VIRTUAL_AXIS[dim.key];
        const position = axis && snapshot.positions?.[motionAxisIdForVirtualAxis(axis)];
        return (
          <div key={dim.key} className="flex items-center justify-between text-body-sm">
            <span className="text-muted-foreground">{dim.label}</span>
            <span className="font-mono tabular-nums text-foreground">
              {position == null ? "—" : formatMonitorDimension(position, dim.unit, displayUnit)}
            </span>
          </div>
        );
      })}
    </section>
  );
};
