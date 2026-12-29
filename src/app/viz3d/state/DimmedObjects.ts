import type { DimLevel } from "../objects/scene-object-dim";
import type { SceneObjectHandle } from "../objects/SceneObjectRegistry";

type DimTarget = Pick<SceneObjectHandle, "id" | "setDimmed">;

/** 记录需要变淡的物体 id；handle 重建后可重复 apply */
export class DimmedObjects {
  private levels = new Map<string, DimLevel>();

  /** faintIds 是很淡的背景，和 ids 重复时按它 */
  set(ids: readonly string[], faintIds: readonly string[] = []): void {
    this.levels = new Map([
      ...ids.map((id) => [id, "dimmed"] as const),
      ...faintIds.map((id) => [id, "faint"] as const),
    ]);
  }

  apply(handles: Iterable<DimTarget>): void {
    for (const handle of handles) {
      handle.setDimmed(this.levels.get(handle.id) ?? null);
    }
  }

  clear(): void {
    this.levels.clear();
  }
}
