import { useProject } from "@/app/project/use-project";
import { useSelection } from "../../../hooks/use-selection";
import { useControlledObjects } from "../../../hooks/use-controlled-objects";
import { AxisDetailPanel } from "./axis-detail-panel";
import { DetailActiveAlarms } from "./detail-active-alarms";
import { DetailModelInfo } from "./detail-model-info";
import { DetailRelatedProgram } from "./detail-related-program";
import { useAxisDetailSamples } from "./use-axis-detail-samples";
import { useDetailAxes } from "./use-detail-axes";

const ProjectDetail = () => {
  const { multiSelectedIds } = useSelection();
  const { getById } = useControlledObjects();
  const axes = useDetailAxes();
  const { samples, now, diagnosticIds } = useAxisDetailSamples(axes);
  const model = multiSelectedIds.length === 1 ? getById(multiSelectedIds[0]) : undefined;

  if (!model && !axes.length) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-body-sm text-muted-foreground">
        {multiSelectedIds.length ? "所选物体没有关联电机" : "请在监控网格或 3D 中选择物体或电机"}
      </div>
    );
  }

  return (
    <div className="custom-scrollbar h-full overflow-y-auto">
      {axes.length > 0 && <AxisDetailPanel axes={axes} samples={samples} now={now} diagnosticIds={diagnosticIds} />}
      {model && (
        <>
          <DetailModelInfo snapshot={model} />
          {!axes.length && <p className="px-3 py-2 text-body-sm text-muted-foreground">所选物体没有关联电机</p>}
          <DetailActiveAlarms snapshot={model} />
          <DetailRelatedProgram objectName={model.descriptor.name} />
        </>
      )}
    </div>
  );
};

export const DetailTab = () => {
  const { currentProject } = useProject();
  return currentProject ? <ProjectDetail key={currentProject.id} /> : (
    <div className="grid h-full place-items-center text-body-sm text-muted-foreground">请先打开工程</div>
  );
};
