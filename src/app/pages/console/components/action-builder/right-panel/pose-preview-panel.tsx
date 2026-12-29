import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { countPoseTargets, type PoseEditTarget } from "../pose-handle-targets";
import type { PoseAxisWrite } from "../sequence-ops";
import { formatDurationSeconds, type ControlledObject } from "../timeline/timeline-data";
import { PanelBackButton } from "./panel-back-button";
import { PreviewAxesEditor } from "./preview-axes-editor";

/** 按一下把修改中的全部定下来，所以个数按全部算，不只是右侧正显示的这几台 */
export const CommitPreviewButton = ({ targets, onCommit, disabled }: {
  targets: ReadonlyMap<number, PoseEditTarget>;
  onCommit: () => void;
  disabled?: boolean;
}) => {
  const { updates, adds } = countPoseTargets(targets);
  return (
    <div className="shrink-0 bg-background px-3 pb-3">
      <button
        type="button"
        className="h-10 w-full rounded-sm bg-primary text-body-sm font-semibold text-primary-foreground focus-visible:outline-ring disabled:opacity-40"
        disabled={disabled}
        onClick={onCommit}
      >
        {updates === 0 ? "添加位姿" : adds === 0 ? `更新 ${updates} 个位姿` : `更新 ${updates} 个、添加 ${adds} 个位姿`}
      </button>
    </div>
  );
};

/** 几个模型一起调：只标多选和个数，是哪几台在 3D 视图和时间轴上看得到 */
const MultiSelectBadge = ({ count }: { count: number }) => (
  <span
    title={`${count} 个模型一起调整`}
    className="ml-1 inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-accent px-2 text-body-sm text-primary"
  >
    多选<span className="font-mono text-mono-sm tabular-nums">{count}</span>
  </span>
);

/**
 * 在 3D 视图里拖了还没有位姿的模型：在游标处调好各虚轴，再添加成位姿；
 * 返回放弃这次调整，属性回到之前的内容。
 */
export const PosePreviewPanel = ({
  atMs,
  values,
  targets,
  getTimelineObject,
  onWrite,
  onAddPose,
  onBack,
}: {
  atMs: number;
  values: ReadonlyMap<number, VirtualAxisValues>;
  /** 修改中的全部，不只是 values 里的这几台 */
  targets: ReadonlyMap<number, PoseEditTarget>;
  getTimelineObject: (id: number) => ControlledObject | undefined;
  onWrite: (write: PoseAxisWrite) => void;
  onAddPose: () => void;
  onBack: () => void;
}) => {
  return (
    <section aria-label="新位姿" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 bg-muted px-3">
        <div className="flex min-w-0 items-center gap-1">
          <PanelBackButton title="放弃调整" onClick={onBack} />
          <h2 className="truncate text-label-caps text-foreground">新位姿</h2>
          {values.size > 1 ? <MultiSelectBadge count={values.size} /> : null}
        </div>
        <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
          {formatDurationSeconds(atMs)}
        </span>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-background p-3">
        <PreviewAxesEditor values={values} getTimelineObject={getTimelineObject} onWrite={onWrite} />
      </div>
      <CommitPreviewButton targets={targets} disabled={values.size === 0} onCommit={onAddPose} />
    </section>
  );
};
