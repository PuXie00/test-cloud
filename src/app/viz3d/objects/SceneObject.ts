import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type {
  Disposable,
  HoistTravelInput,
  RuntimeTransform,
  SceneObjectConfig,
  SceneObjectStatus,
  Vec3,
  Viz3DColorMap,
} from "../types";
import { createPresetMesh } from "./PresetGeometry";
import { createPbrStandardMaterial } from "../materials/pbr-material";
import {
  createFrontOrientationMarker,
  syncFrontOrientationMarker,
} from "./front-orientation-marker";
import { HoistPointVisual } from "./HoistPointVisual";
import { computeHoistPointScale, resolveHoistPointLocalPosition } from "./hoist-point-layout";
import { PRESET_LIGHT_LAYER } from "../babylon/layers";
import {
  cloneHierarchy,
  getNodeMetadata,
  getWorldBounds,
  getWorldPosition,
  hexStringToColor3,
  setNodeMetadata,
  type WorldBounds,
} from "../babylon/utils";
import {
  getTemplateNativeSizeM,
  setTemplateNativeSizeM,
  uniformScaleForWidth,
} from "../loaders/model-native-size";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import {
  DEFAULT_HOIST_LABEL_MODE,
  type HoistLabelMode,
} from "../hoist-label-mode";
import { applyVisibility, dimVisibility, type DimLevel } from "./scene-object-dim";
import { applyRuntimePivot, resetRuntimePivot } from "./runtime-pivot";
import { resolveHoistTravel } from "../telemetry/hoist-travel";
import { ModelTint } from "./model-tint";
import { boxOutlinePaths, dashedPaths, presetOutlinePaths } from "./preset-outline";
import { BodyOutline, type BodyOutlineShape } from "./BodyOutline";

export type ModelTemplateProvider = (id: string) => TransformNode | undefined;

/** 未耦合、离线时机身透明，靠棱线看形状；未耦合的导入模型细节都在机身上，淡得少一些 */
const SEE_THROUGH_VISIBILITY = 0.28;
const UNCOUPLED_MODEL_VISIBILITY = 0.45;
/** 朝向条比机身淡得少，仍看得出朝哪边 */
const SEE_THROUGH_MARKER_VISIBILITY = 0.45;
/** 未耦合的玻璃自带一点光（占本色的比例），背光的面也不发黑 */
const GLASS_GLOW = 0.2;
/** 棱线往白里提多少：未耦合是亮边，离线只提到暗色也看得清 */
const UNCOUPLED_LINE_WHITE = 0.5;
const OFFLINE_LINE_WHITE = 0.2;

export class SceneObject implements Disposable {
  readonly id: string;
  readonly root: TransformNode;
  readonly runtimePivot: TransformNode;
  private visual: TransformNode;
  private bodyMesh: Mesh | null = null;
  private frontMarker: Mesh | null = null;
  private presetMaterial: PBRMaterial | null = null;
  /** 导入模型的染色副本材质；仅模型 visual 有 */
  private modelTint: ModelTint | null = null;
  private usesModelVisual = false;
  private config: SceneObjectConfig;
  private previewColorHex: string | null = null;
  private hoistPoints = new Map<string, HoistPointVisual>();
  private fallbackBodyMesh: Mesh | null = null;
  private visualRevision = 0;
  private dimLevel: DimLevel | null = null;
  private readonly outline: BodyOutline;

  constructor(
    config: SceneObjectConfig,
    private readonly scene: Scene,
    private colors: Viz3DColorMap,
    private getModelTemplate?: ModelTemplateProvider,
    private readonly getHoistLabelMode: () => HoistLabelMode = () => DEFAULT_HOIST_LABEL_MODE,
  ) {
    this.id = config.id;
    this.config = config;
    this.root = new TransformNode(`viz3d-object-${config.id}`, scene);
    setNodeMetadata(this.root, "viz3dObjectId", config.id);

    this.runtimePivot = new TransformNode(`viz3d-object-${config.id}-pivot`, scene);
    this.runtimePivot.parent = this.root;
    this.outline = new BodyOutline(scene, this.runtimePivot);

    this.visual = new TransformNode(`viz3d-object-${config.id}-visual`, scene);
    this.rebuildVisual(config);
    this.applyTransformFromConfig(config);
    // Create path must sync hoists too — applyConfig only runs on subsequent setObjects.
    this.syncHoistPoints(config);
  }

  get object3d(): TransformNode {
    return this.root;
  }

  get attachmentPivot(): TransformNode {
    return this.runtimePivot;
  }

  getVisualRoot(): TransformNode {
    return this.visual;
  }

  getVisualRevision(): number {
    return this.visualRevision;
  }

  get selectionBoundsTarget(): TransformNode {
    return this.visual;
  }

  getConfig(): SceneObjectConfig {
    return this.config;
  }

  getTransformCenterWorldPosition(): Vec3 {
    const { centerOffset } = this.config;
    const world = Vector3.TransformCoordinates(
      new Vector3(centerOffset.x, centerOffset.y, centerOffset.z),
      this.runtimePivot.computeWorldMatrix(true),
    );
    return { x: world.x, y: world.y, z: world.z };
  }

  /**
   * 物体虚轴标签的锚点：第一个吊点在顶面的挂点，随运行姿态移动（吊点隐藏时也按它的位置）；
   * 没有吊点的物体取变换中心
   */
  getLabelAnchorWorldPosition(): Vec3 {
    const first = this.config.hoistAxes?.[0];
    if (!first) return this.getTransformCenterWorldPosition();
    const local = resolveHoistPointLocalPosition(this.config.dimensions, first.mount);
    const world = Vector3.TransformCoordinates(
      new Vector3(local.x, local.y, local.z),
      this.runtimePivot.computeWorldMatrix(true),
    );
    return { x: world.x, y: world.y, z: world.z };
  }

  applyConfig(config: SceneObjectConfig): void {
    const visualKindChanged = this.shouldRebuildVisual(config);
    const dimsChanged =
      config.dimensions.w !== this.config.dimensions.w ||
      config.dimensions.h !== this.config.dimensions.h ||
      config.dimensions.d !== this.config.dimensions.d;
    if (visualKindChanged) {
      this.rebuildVisual(config);
    } else if (this.usesModelVisual) {
      if (dimsChanged) {
        this.applyModelDimensions(config.dimensions);
      }
    } else {
      const holeChanged =
        config.holeDimensions?.w !== this.config.holeDimensions?.w ||
        config.holeDimensions?.d !== this.config.holeDimensions?.d;
      const shapeOrDimsChanged = config.shape !== this.config.shape || dimsChanged || holeChanged;
      if (shapeOrDimsChanged) {
        const mesh = this.bodyMesh;
        if (!mesh) return;
        const nextMesh = createPresetMesh(
          config.shape,
          config.dimensions,
          this.scene,
          config.holeDimensions,
        );
        nextMesh.parent = mesh.parent;
        nextMesh.position.copyFrom(mesh.position);
        nextMesh.rotation.copyFrom(mesh.rotation);
        nextMesh.scaling.copyFrom(mesh.scaling);
        nextMesh.material = mesh.material;
        nextMesh.layerMask = mesh.layerMask;
        nextMesh.receiveShadows = false;
        setNodeMetadata(nextMesh, "viz3dObjectId", config.id);
        // 保留 material（与 this.presetMaterial 共享），只换几何
        // 朝向标记挂在 body 下：先摘掉再挂到新 mesh，避免随旧 mesh dispose
        const marker = this.frontMarker;
        if (marker) {
          marker.parent = null;
        }
        mesh.dispose(false, false);
        this.bodyMesh = nextMesh;
        nextMesh.visibility = dimVisibility(this.dimLevel);
        applyVisibility(nextMesh, dimVisibility(this.dimLevel));
        if (marker) {
          marker.parent = nextMesh;
          syncFrontOrientationMarker(nextMesh, marker);
        } else {
          this.attachFrontMarker(nextMesh);
        }
      }
    }

    this.applyTransformFromConfig(config);
    this.config = config;
    this.refreshColor();
    this.syncHoistPoints(config);
    this.applyAppearance();
  }

  applyRuntimeTransform(transform: RuntimeTransform): void {
    this.root.position.set(transform.position.x, transform.position.y, transform.position.z);
    applyRuntimePivot(this.runtimePivot, transform);
  }

  getWorldBounds(): WorldBounds {
    return getWorldBounds(this.selectionBoundsTarget);
  }

  getBodyMesh(): Mesh {
    if (this.bodyMesh) {
      return this.bodyMesh;
    }
    const childMesh = this.visual.getChildMeshes(false).find((mesh): mesh is Mesh => mesh instanceof Mesh);
    if (childMesh) {
      return childMesh;
    }
    if (!this.fallbackBodyMesh) {
      this.fallbackBodyMesh = MeshBuilder.CreateBox("viz3d-body-fallback", { size: 1 }, this.scene);
    }
    return this.fallbackBodyMesh;
  }

  setStatus(status: SceneObjectStatus | undefined): void {
    this.config = { ...this.config, status };
    this.refreshColor();
  }

  setColor(hex: string): void {
    this.config = { ...this.config, color: hex };
    this.refreshColor();
  }

  previewColor(hex: string | null): void {
    if (hex === this.previewColorHex) return;
    this.previewColorHex = hex;
    this.refreshColor();
  }

  setCenterOffset(offset: Vec3): void {
    this.config = { ...this.config, centerOffset: offset };
  }

  getTransform(): { position: Vec3; rotation: Vec3; scale: Vec3 } {
    return {
      position: {
        x: this.root.position.x,
        y: this.root.position.y,
        z: this.root.position.z,
      },
      rotation: {
        x: this.root.rotation.x,
        y: this.root.rotation.y,
        z: this.root.rotation.z,
      },
      scale: {
        x: this.root.scaling.x,
        y: this.root.scaling.y,
        z: this.root.scaling.z,
      },
    };
  }

  applyColors(colors: Viz3DColorMap): void {
    this.colors = colors;
    this.refreshColor();
  }

  setDimmed(level: DimLevel | null): void {
    if (this.dimLevel === level) return;
    this.dimLevel = level;
    this.applyAppearance();
  }

  /** 把变淡、未耦合、离线写到 visual 与全部吊点；visual / 吊点重建后必须重放 */
  private applyAppearance(): void {
    const { uncoupled = false, offline = false } = this.config;
    const visibility = dimVisibility(this.dimLevel);
    // 未耦合、离线的本来就透；当背景时再淡一点，和别的一样退到后面
    const atMost = (value: number) => (this.dimLevel === "faint" ? Math.min(value, visibility) : value);
    if (uncoupled || offline) {
      applyVisibility(this.visual, atMost(uncoupled && this.usesModelVisual ? UNCOUPLED_MODEL_VISIBILITY : SEE_THROUGH_VISIBILITY));
      if (this.frontMarker) this.frontMarker.visibility = atMost(SEE_THROUGH_MARKER_VISIBILITY);
    } else {
      applyVisibility(this.visual, visibility);
    }
    if (this.presetMaterial) {
      // 玻璃连里侧的面一起画，比只画朝外的面更亮、有厚度；离线的是空壳，不画里侧
      this.presetMaterial.backFaceCulling = !uncoupled;
      this.presetMaterial.separateCullingPass = uncoupled;
    }
    for (const hoist of this.hoistPoints.values()) {
      applyVisibility(hoist.root, visibility);
    }
    this.syncOutline();
  }

  private syncOutline(): void {
    const { uncoupled, offline, color } = this.config;
    if (!uncoupled && !offline) {
      this.outline.hide();
      return;
    }
    const line = Color3.Lerp(
      hexStringToColor3(this.previewColorHex ?? color),
      Color3.White(),
      uncoupled ? UNCOUPLED_LINE_WHITE : OFFLINE_LINE_WHITE,
    );
    // 棱线不吃 visibility，变淡时直接压暗
    this.outline.show(this.outlineShape(), this.dimLevel ? line.scale(dimVisibility(this.dimLevel)) : line);
  }

  private outlineShape(): BodyOutlineShape {
    const { shape, dimensions, holeDimensions, offline } = this.config;
    const model = this.usesModelVisual;
    const size = model ? this.modelSize() : dimensions;
    // 导入模型不逐边描：桁架这类镂空模型描完比实心的还亮，看着像已经耦合
    const edges = () => (model ? boxOutlinePaths(size) : presetOutlinePaths(shape, dimensions, holeDimensions));
    return {
      key: [offline ? "dashed" : "solid", model ? "model" : shape, size.w, size.h, size.d, holeDimensions?.w, holeDimensions?.d].join("/"),
      paths: () => (offline ? dashedPaths(edges(), size) : edges()),
      shell: model && !offline ? size : null,
    };
  }

  /** 导入模型按配置的宽等比缩放后的实际大小 */
  private modelSize(): SceneObjectConfig["dimensions"] {
    const native = getTemplateNativeSizeM(this.visual);
    const scale = this.visual.scaling.x;
    return native ? { w: native.w * scale, h: native.h * scale, d: native.d * scale } : this.config.dimensions;
  }

  dispose(): void {
    this.clearHoistPoints();
    this.outline.dispose();
    this.fallbackBodyMesh?.dispose(false, true);
    this.fallbackBodyMesh = null;
    this.detachVisual();
    this.root.dispose();
  }

  private shouldRebuildVisual(next: SceneObjectConfig): boolean {
    const nextModelId = next.model?.id;
    const prevModelId = this.config.model?.id;
    if (nextModelId !== prevModelId) {
      return true;
    }

    const nextTemplate = nextModelId ? this.getModelTemplate?.(nextModelId) : undefined;
    const nextUsesModel = Boolean(nextTemplate);
    // 仅模型/预设形态切换时整树重建；shape/dimensions 由 applyConfig 就地换 mesh
    return nextUsesModel !== this.usesModelVisual;
  }

  private rebuildVisual(config: SceneObjectConfig): void {
    this.visualRevision += 1;
    this.detachVisual();
    const template = config.model?.id ? this.getModelTemplate?.(config.model.id) : undefined;
    if (template) {
      this.mountModelVisual(template, config.id, config.dimensions);
    } else {
      this.mountPresetVisual(config);
    }
    this.applyAppearance();
  }

  private attachFrontMarker(body: Mesh): void {
    if (!this.presetMaterial) return;
    this.frontMarker = createFrontOrientationMarker(body);
    // 挂到 body 上，布局使用 body 局部包围盒，改尺寸/位移后仍正确
    this.frontMarker.parent = body;
  }

  private mountModelVisual(
    template: TransformNode,
    objectId: string,
    dimensions: { w: number; h: number; d: number },
  ): void {
    const clone = cloneHierarchy(template, this.scene, `viz3d-model-${objectId}`);
    const native = getTemplateNativeSizeM(template);
    if (native) {
      setTemplateNativeSizeM(clone, native);
    }
    setNodeMetadata(clone, "viz3dObjectId", objectId);
    clone.getChildMeshes().forEach((mesh) => {
      mesh.receiveShadows = false;
    });
    this.visual = clone;
    this.bodyMesh = null;
    this.frontMarker = null;
    this.usesModelVisual = true;
    this.presetMaterial = null;
    this.modelTint = new ModelTint(this.scene);
    this.visual.parent = this.runtimePivot;
    this.applyModelDimensions(dimensions);
    this.refreshColor();
  }

  /** Uniform scale from width only — preserves model proportions (no stretch). */
  private applyModelDimensions(dimensions: { w: number; h: number; d: number }): void {
    if (!this.usesModelVisual) return;
    const native = getTemplateNativeSizeM(this.visual);
    if (!native) {
      this.visual.scaling.set(1, 1, 1);
      return;
    }
    const scale = uniformScaleForWidth(native, dimensions.w);
    this.visual.scaling.set(scale, scale, scale);
  }

  private mountPresetVisual(config: SceneObjectConfig): void {
    this.presetMaterial = createPbrStandardMaterial({ scene: this.scene });
    const body = createPresetMesh(config.shape, config.dimensions, this.scene, config.holeDimensions);
    body.layerMask |= PRESET_LIGHT_LAYER;
    body.receiveShadows = false;
    body.material = this.presetMaterial;
    setNodeMetadata(body, "viz3dObjectId", config.id);

    const group = new TransformNode(`viz3d-preset-${config.id}`, this.scene);
    body.parent = group;
    this.bodyMesh = body;
    this.visual = group;
    this.usesModelVisual = false;
    this.attachFrontMarker(body);
    this.visual.parent = this.runtimePivot;
    this.refreshColor();
  }

  private detachVisual(): void {
    if (this.usesModelVisual) {
      // 材质、贴图与模型模板共用，由 ModelLoader 清理模板时销毁；本物体的染色副本自己销毁
      this.modelTint?.dispose();
      this.modelTint = null;
      this.visual.dispose(false, false);
    } else {
      // 预设：销毁几何与朝向标记；material 单独 dispose（mesh.dispose 勿带材质）
      this.bodyMesh?.dispose(false, false);
      this.frontMarker?.dispose(false, true);
      this.presetMaterial?.dispose();
      if (this.visual.parent || this.visual.getChildren().length > 0) {
        this.visual.dispose(false, false);
      }
    }
    this.visual.parent = null;
    this.bodyMesh = null;
    this.frontMarker = null;
    this.presetMaterial = null;
  }

  private applyTransformFromConfig(config: SceneObjectConfig): void {
    this.visual.position.set(0, 0, 0);
    this.root.position.set(config.position.x, config.position.y, config.position.z);
    this.root.rotation.set(config.rotation.x, config.rotation.y, config.rotation.z);
    resetRuntimePivot(this.runtimePivot);
  }

  private refreshColor(): void {
    // 运行状态由驱动单元标签的颜色表达（见 DriveUnitLabels.setStatus），不改物体颜色
    const hex = this.previewColorHex ?? this.config.color;
    this.syncOutline();
    if (this.presetMaterial) {
      const { albedoColor, emissiveColor } = this.presetMaterial;
      // 工程色值为 sRGB，PBR 的反照率使用线性颜色。
      hexStringToColor3(hex).toLinearSpaceToRef(albedoColor, this.scene.getEngine().useExactSrgbConversions);
      albedoColor.scaleToRef(this.config.uncoupled ? GLASS_GLOW : 0, emissiveColor);
      return;
    }
    // 模型默认保持自己的颜色和贴图；打开 tintModel 才把没贴图的部分染成物体颜色（见 ModelTint）
    this.modelTint?.apply(
      this.visual,
      this.previewColorHex !== null || this.config.tintModel ? hexStringToColor3(hex) : null,
    );
  }

  private clearHoistPoints(): void {
    for (const visual of this.hoistPoints.values()) {
      visual.dispose();
    }
    this.hoistPoints.clear();
  }

  private syncHoistPoints(config: SceneObjectConfig): void {
    if (!config.showHoistPoints || !config.hoistAxes?.length) {
      this.clearHoistPoints();
      return;
    }

    const dimensions = config.dimensions;
    const scale = computeHoistPointScale(dimensions);
    const activeKeys = new Set<string>();

    for (const axis of config.hoistAxes) {
      if (config.hoistMotorIds && !config.hoistMotorIds.includes(axis.motorId ?? "")) continue;
      activeKeys.add(axis.key);
      let visual = this.hoistPoints.get(axis.key);
      if (!visual) {
        visual = new HoistPointVisual(this.scene, scale);
        visual.root.parent = this.runtimePivot;
        this.hoistPoints.set(axis.key, visual);
      } else {
        visual.setScale(scale);
      }

      const pos = resolveHoistPointLocalPosition(dimensions, axis.mount);
      visual.root.position.set(pos.x, pos.y, pos.z);
      visual.setLabelSource(axis.index, axis.motorDisplayIndex ?? null);
      visual.setLabelMode(this.getHoistLabelMode());
      visual.setBindingIdentity(config.id, axis.key, axis.motorId);
      const { motorId } = axis;
      visual.setBound(motorId !== null, motorId === null ? null
        : config.selectedMotorIds?.includes(motorId) ? "selected"
          : config.inspectedMotorIds?.includes(motorId) ? "inspected" : null);
      visual.setObjectColor(config.uncoupled ? config.color : null);
      const labels = config.hoistLabels ?? "all";
      visual.setLabelVisible(labels === "all" || (labels === "unbound" && motorId === null));
    }

    for (const [key, visual] of this.hoistPoints) {
      if (!activeKeys.has(key)) {
        visual.dispose();
        this.hoistPoints.delete(key);
      }
    }
    this.applyAppearance();
  }

  /** 按电机的实时情况画位置线 / 表盘并着色；表中没有的只留吊点 */
  applyHoistTravel(byMotorId: ReadonlyMap<string, HoistTravelInput>): void {
    for (const axis of this.config.hoistAxes ?? []) {
      const visual = this.hoistPoints.get(axis.key);
      if (!visual) continue;
      const input = axis.motorId ? byMotorId.get(axis.motorId) : undefined;
      visual.setMotorState(input?.state ?? "idle");
      visual.setTravel(
        input && input.position !== null
          ? resolveHoistTravel(input.axisKind, input.position, input.direction)
          : null,
      );
    }
  }

  refreshHoistLabels(mode: HoistLabelMode): void {
    for (const visual of this.hoistPoints.values()) {
      visual.setLabelMode(mode);
    }
  }

  listHoistPointSelectionTargets(): { motorId: string; target: TransformNode }[] {
    return [...this.hoistPoints.values()].flatMap((visual) => {
      const motorId = getNodeMetadata(visual.root, "viz3dMotorId");
      return typeof motorId === "string" && visual.root.isEnabled()
        ? [{ motorId, target: visual.selectionBoundsTarget }]
        : [];
    });
  }

  /** 可见吊点（含未绑电机）的中心：贴物体顶面的挂点，测量吸附用 */
  listHoistPointAnchors(): Vec3[] {
    return [...this.hoistPoints.values()].flatMap((visual) =>
      visual.root.isEnabled() ? [getWorldPosition(visual.root)] : [],
    );
  }

  /** 吊点和位置线线头的世界坐标；这台电机的吊点没画时为 undefined */
  getHoistTravelEnds(motorId: string): { hoist: Vec3; end: Vec3 } | undefined {
    for (const visual of this.hoistPoints.values()) {
      if (getNodeMetadata(visual.root, "viz3dMotorId") === motorId) {
        return visual.getTravelEnds();
      }
    }
    return undefined;
  }
}
