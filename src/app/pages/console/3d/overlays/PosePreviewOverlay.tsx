import { countPoseTargets } from "../../components/action-builder/pose-handle-targets";
import { useActionBuilder } from "../../components/action-builder/use-action-builder";

/**
 * 修改条：在 3D 里拖了位姿手柄、还没更新或添加时出现，样子和 GO 条一样。
 * 写修改中的全部模型，点到别的模型上也看得出还有没定下来的；和右侧底部那个按钮是同一件事。
 */
export const PosePreviewOverlay = () => {
  const { posePreview, clearPosePreview, handleCreatePose, getTimelineObject } = useActionBuilder();
  if (!posePreview || posePreview.values.size === 0) return null;

  const objectIds = [...posePreview.values.keys()];
  const { updates, adds } = countPoseTargets(posePreview.targets);
  const who = objectIds.length === 1
    ? (getTimelineObject(objectIds[0]!)?.name ?? `物体 ${objectIds[0]}`)
    : `${objectIds.length} 台`;

  return (
    <div
      role="group"
      aria-label="修改位姿"
      className="pointer-events-auto flex items-center gap-3 rounded-md bg-card px-3 py-2 shadow-[0_4px_24px_rgba(0,0,0,0.4)]"
    >
      <span className="flex min-w-0 items-center gap-2 text-body-sm text-foreground">
        <span className="inline-block size-2 shrink-0 rounded-full bg-primary" aria-hidden />
        <span className="max-w-56 truncate">修改中 · {who}</span>
      </span>
      <button
        type="button"
        onClick={() => handleCreatePose(objectIds)}
        className="h-7 shrink-0 rounded-sm bg-primary px-3 text-body-sm font-semibold text-primary-foreground [@media(pointer:coarse)]:h-10"
      >
        {updates === 0 ? "添加" : adds === 0 ? "更新" : "更新并添加"}
      </button>
      <button
        type="button"
        onClick={clearPosePreview}
        className="h-7 shrink-0 rounded-sm border border-primary px-3 text-body-sm text-primary hover:bg-primary/10 [@media(pointer:coarse)]:h-10"
      >
        取消
      </button>
    </div>
  );
};
