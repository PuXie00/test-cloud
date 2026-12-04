import type { Scene } from "@babylonjs/core/scene";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import type { SceneObjectHandle } from "../objects/SceneObjectRegistry";
import type { SetupMotionRangePreview, VirtualAxisId, VirtualAxisValues, Viz3DColorMap } from "../types";
import { GoShadow } from "./GoShadow";

export type SetupMotionRangeReadout = Omit<SetupMotionRangePreview, "swingRange"> & {
  name: string;
  unit: "mm" | "°";
  phase: "min" | "toMax" | "max" | "toMin";
};

type Preview = { handle: SceneObjectHandle; visualRevision: number; shadow: GoShadow };
type GetHandle = (id: string) => SceneObjectHandle | undefined;

const DWELL_MS = 350;
const TRAVEL_MS = 1650;
const HALF_CYCLE_MS = DWELL_MS + TRAVEL_MS;
const PREVIEW_TILT_DEG = 30;

const previewSwingAngle = (range: SetupMotionRangePreview["swingRange"]): number => {
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min > range.max) return 0;
  const angle = Math.abs(range.min) > Math.abs(range.max) ? -PREVIEW_TILT_DEG : PREVIEW_TILT_DEG;
  return Math.min(range.max, Math.max(range.min, angle));
};

const progressAt = (elapsed: number): { fraction: number; phase: SetupMotionRangeReadout["phase"] } => {
  const time = elapsed % (HALF_CYCLE_MS * 2);
  if (time < DWELL_MS) return { fraction: 0, phase: "min" };
  if (time < HALF_CYCLE_MS) return { fraction: (time - DWELL_MS) / TRAVEL_MS, phase: "toMax" };
  if (time < HALF_CYCLE_MS + DWELL_MS) return { fraction: 1, phase: "max" };
  return { fraction: (HALF_CYCLE_MS * 2 - time) / TRAVEL_MS, phase: "toMin" };
};

/** 搭建页的模型行程动画独立于场景本体和 GO 影子。 */
export class SetupMotionRangeController {
  private ranges = new Map<string, SetupMotionRangePreview>();
  private readonly previews = new Map<string, Preview>();
  private startedAt: number | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly getHandle: GetHandle,
    private readonly colors: Viz3DColorMap,
    private readonly getMountParent: GetHandle,
  ) {}

  set(ranges: readonly SetupMotionRangePreview[]): void {
    const next = new Map<string, SetupMotionRangePreview>();
    for (const range of ranges) {
      const span = range.max - range.min;
      if (Number.isFinite(span) && span >= 0) {
        next.set(range.objectId, { ...range, swingRange: range.swingRange && { ...range.swingRange } });
      }
    }
    const unchanged = next.size === this.ranges.size && [...next.values()].every(({ objectId, axis, min, max, swingRange }) => {
      const previous = this.ranges.get(objectId);
      return previous?.axis === axis && previous.min === min && previous.max === max &&
        previous.swingRange?.min === swingRange?.min && previous.swingRange?.max === swingRange?.max;
    });
    if (unchanged) return;

    this.ranges = next;
    this.removePreviews([...this.previews.keys()].filter((id) => !next.has(id)));
    this.startedAt = null;
  }

  update(now: number): readonly SetupMotionRangeReadout[] {
    if (!Number.isFinite(now) || this.ranges.size === 0) return [];

    const readouts = new Map<string, SetupMotionRangeReadout>();
    for (const [id, range] of this.ranges) {
      const handle = this.getHandle(id);
      const config = handle?.getConfig();
      const controlType = config?.kinematics?.controlType;
      if (!handle || !config || !controlType) continue;
      const enabledAxes: readonly VirtualAxisId[] = ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[controlType];
      if (!enabledAxes?.includes(range.axis)) continue;

      this.startedAt ??= now;
      const progress = progressAt(Math.max(0, now - this.startedAt));
      const rotation = controlType === "singlePointRotation" || controlType === "continuousRotation";
      const showsSwingDirection = controlType === "multiPointSwing" && range.axis === "v3";
      const periodic = rotation || showsSwingDirection;
      const span = range.max - range.min;
      // 长角度行程只省略重复的整圈，仍然经过完整一圈并停在原上限朝向。
      const visualSpan = periodic && span > 360 ? 360 + span % 360 : span;
      const start = periodic ? range.min % 360 : range.min;
      const values: VirtualAxisValues = { [range.axis]: start + visualSpan * progress.fraction };
      // 多点摆的 v3 控制倾斜方向，保留一个配置范围内的 v2 摆角才能看到方向改变。
      if (showsSwingDirection) values.v2 = previewSwingAngle(range.swingRange);
      this.showPreview(id, handle, values);
      readouts.set(id, {
        objectId: id,
        axis: range.axis,
        min: range.min,
        max: range.max,
        name: config.name ?? id,
        unit: range.axis === "v1" && !rotation ? "mm" : "°",
        phase: span === 0 ? "min" : progress.phase,
      });
    }

    this.removePreviews([...this.previews.keys()].filter((id) => !readouts.has(id)));
    for (const [id, preview] of this.previews) {
      const parent = this.getMountParent(id);
      const pivot = parent ? (this.previews.get(parent.id)?.shadow.attachmentPivot ?? parent.attachmentPivot) : null;
      preview.shadow.setParentNode(pivot);
    }
    return [...readouts.values()];
  }

  dispose(): void {
    this.set([]);
  }

  private showPreview(id: string, handle: SceneObjectHandle, values: VirtualAxisValues): void {
    const existing = this.previews.get(id);
    const visualRevision = handle.getVisualRevision();
    if (existing?.handle === handle && existing.visualRevision === visualRevision && existing.shadow.setTarget(values)) return;
    if (existing) this.removePreviews([id]);
    const shadow = new GoShadow(handle, values, this.scene, this.colors, {
      namePrefix: "viz3d-setup-range",
      connector: false,
    });
    this.previews.set(id, { handle, visualRevision, shadow });
  }

  private removePreviews(ids: readonly string[]): void {
    if (ids.length === 0) return;
    // 先摘开预览父子节点，避免释放父模型时一并释放仍在预览的子模型。
    for (const { shadow } of this.previews.values()) shadow.setParentNode(null);
    for (const id of ids) {
      this.previews.get(id)?.shadow.dispose();
      this.previews.delete(id);
    }
  }
}
