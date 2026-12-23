import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { LinesMesh } from "@babylonjs/core/Meshes/linesMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { PRESET_LIGHT_LAYER } from "../babylon/layers";
import {
  cloneHierarchy,
  disposeNodeHierarchy,
  getWorldBounds,
  hexToColor3,
  type WorldBounds,
} from "../babylon/utils";
import { resolveVirtualAxisTransform } from "../telemetry/virtual-axis-mapper";
import { createLitStandardMaterial } from "../materials/pbr-material";
import { applyRuntimePivot } from "../objects/runtime-pivot";
import type { SceneObjectHandle } from "../objects/SceneObjectRegistry";
import type { SceneObjectConfig, VirtualAxisValues, Viz3DColorMap } from "../types";

const centerOf = (bounds: WorldBounds): Vector3 =>
  new Vector3(
    (bounds.min.x + bounds.max.x) / 2,
    (bounds.min.y + bounds.max.y) / 2,
    (bounds.min.z + bounds.max.z) / 2,
  );

type GoShadowAppearance = {
  namePrefix?: string;
  color?: number;
  connector?: boolean;
};

export class GoShadow {
  private readonly root: TransformNode;
  private readonly pivot: TransformNode;
  private readonly visual: TransformNode;
  private line: LinesMesh | null = null;
  private disposed = false;

  private readonly config: SceneObjectConfig;

  constructor(
    private readonly handle: SceneObjectHandle,
    target: VirtualAxisValues,
    private readonly scene: Scene,
    colors: Viz3DColorMap,
    appearance: GoShadowAppearance | number = {},
  ) {
    const options: GoShadowAppearance = typeof appearance === "number" ? { color: appearance } : appearance;
    const config = handle.getConfig();
    this.config = config;
    const transform = resolveVirtualAxisTransform(config, target);
    const ghostColor = options.color ?? colors.secondary;
    const prefix = options.namePrefix ?? "viz3d-go-shadow";

    this.root = new TransformNode(`${prefix}-${handle.id}`, scene);
    this.root.position.set(transform.position.x, transform.position.y, transform.position.z);
    this.root.rotation.set(config.rotation.x, config.rotation.y, config.rotation.z);

    this.pivot = new TransformNode(`${prefix}-${handle.id}-pivot`, scene);
    this.pivot.parent = this.root;
    applyRuntimePivot(this.pivot, transform);

    this.visual = cloneHierarchy(handle.getVisualRoot(), scene, `${prefix}-${handle.id}-visual`);
    this.visual.parent = this.pivot;

    const ghost = createLitStandardMaterial({
      scene,
      name: `${prefix}-material-${handle.id}`,
      color: hexToColor3(ghostColor),
      alpha: 0.35,
      backFaceCulling: false,
    });
    for (const mesh of this.visual.getChildMeshes(false)) {
      mesh.layerMask &= ~PRESET_LIGHT_LAYER;
      mesh.material = ghost;
      mesh.isPickable = false;
      // 源物体可能因非成员变淡而 visibility < 1；残影透明度只由 ghost.alpha 决定
      mesh.visibility = 1;
    }

    if (options.connector !== false) {
      this.line = MeshBuilder.CreateLines(
        `${prefix}-line-${handle.id}`,
        { points: [Vector3.Zero(), Vector3.Zero()], updatable: true },
        scene,
      );
      this.line.color = hexToColor3(ghostColor);
      this.line.isPickable = false;
      this.updateConnector();
    }
  }

  /** 挂载子物体的残影挂在父物体残影（或父物体本身）的运动枢轴下 */
  get attachmentPivot(): TransformNode {
    return this.pivot;
  }

  /** 换个目标：只挪根节点和运动枢轴；物体已被换掉（配置不同）时返回 false，要重建 */
  setTarget(target: VirtualAxisValues): boolean {
    if (this.disposed || this.root.isDisposed()) return false;
    const config = this.handle.getConfig();
    if (config !== this.config) return false;
    const transform = resolveVirtualAxisTransform(config, target);
    this.root.position.set(transform.position.x, transform.position.y, transform.position.z);
    applyRuntimePivot(this.pivot, transform);
    return true;
  }

  setParentNode(parent: TransformNode | null): void {
    if (this.disposed || this.root.isDisposed() || this.root.parent === parent) return;
    this.root.parent = parent;
  }

  updateConnector(): void {
    if (this.disposed || !this.line) return;
    const sourceCenter = centerOf(getWorldBounds(this.handle.selectionBoundsTarget));
    const shadowCenter = centerOf(getWorldBounds(this.visual));
    this.line = MeshBuilder.CreateLines(
      this.line.name,
      {
        points: [sourceCenter, shadowCenter],
        instance: this.line,
      },
      this.scene,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.line?.dispose();
    disposeNodeHierarchy(this.visual);
    this.pivot.dispose(false, true);
    this.root.dispose(false, true);
  }
}
