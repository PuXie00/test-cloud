import { Camera } from "@babylonjs/core/Cameras/camera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.dynamicTexture";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import type { Disposable } from "../types";
import { configureUnlitTexturedMaterial } from "../materials/pbr-material";
import { resolveHoistLabelSize } from "./hoist-point-label-size";

const DPR = typeof window !== "undefined" ? Math.min(window.devicePixelRatio, 2) : 2;

/** 贴图边长：凑近看也清楚；远看只有二十来个像素，靠 mipmap 缩小，细框和笔画不会断 */
const TEXTURE_PX = 256 * DPR;

/** 青色只留给选中的牌子；绑好的只写序号，描一圈深色，压在浅色物体上也看得清；没绑电机的是虚线空框 */
const TEXT_COLOR = "#dee3e6";
const TEXT_OUTLINE = "#1b2023";
const EMPTY_BG = "rgba(27, 32, 35, 0.82)";
const SELECTED_BG = "#4cd6fb";
const SELECTED_TEXT = "#003642";

type LabelStyle = { bound: boolean; selected: boolean };

const drawRoundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void => {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
};

export class HoistPointLabel implements Disposable {
  readonly plane: Mesh;
  private readonly scene: Scene;
  private readonly texture: DynamicTexture;
  private readonly material: StandardMaterial;
  private text = "1";
  private style: LabelStyle = { bound: false, selected: false };
  private hasText = false;
  private visible = true;
  private offsetY = 0;
  private baseWidth = 1;
  private baseHeight = 1;
  /** 多格视口每格一台相机：每格渲染前按那台相机定大小 */
  private beforeCameraRenderObserver: Observer<Camera> | null = null;

  constructor(scene: Scene) {
    this.scene = scene;
    this.texture = new DynamicTexture("viz3d-hoist-label", { width: TEXTURE_PX, height: TEXTURE_PX }, scene, true);
    this.texture.hasAlpha = true;
    this.material = new StandardMaterial("viz3d-hoist-label-mat", scene);
    this.material.diffuseTexture = this.texture;
    this.material.emissiveTexture = this.texture;
    this.material.opacityTexture = this.texture;
    this.material.useAlphaFromDiffuseTexture = true;
    this.material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
    configureUnlitTexturedMaterial(this.material);
    this.material.backFaceCulling = false;

    this.plane = MeshBuilder.CreatePlane("viz3d-hoist-label-plane", { size: 1 }, scene);
    this.plane.material = this.material;
    this.plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.plane.isPickable = false;
    this.plane.setEnabled(false);
    this.redraw();

    this.beforeCameraRenderObserver = scene.onBeforeCameraRenderObservable.add((camera) =>
      this.syncSize(camera),
    );
    this.syncSize(scene.activeCamera);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.plane.setEnabled(visible && this.hasText);
  }

  setText(text: string): void {
    this.hasText = true;
    this.plane.setEnabled(this.visible);
    if (this.text === text) return;
    this.text = text;
    this.redraw();
  }

  /** 牌子按基础尺寸时中心的高度；镜头拉远、牌子放大时底边不动，不压住吊环 */
  setOffsetY(offsetY: number): void {
    this.offsetY = offsetY;
    this.syncSize();
  }

  setSpriteSize(width: number, height: number): void {
    this.baseWidth = width;
    this.baseHeight = height;
    this.syncSize();
  }

  setAppearance(bound: boolean, selected: boolean): void {
    if (this.style.bound === bound && this.style.selected === selected) return;
    this.style = { bound, selected };
    this.redraw();
  }

  dispose(): void {
    if (this.beforeCameraRenderObserver) {
      this.scene.onBeforeCameraRenderObservable.remove(this.beforeCameraRenderObserver);
      this.beforeCameraRenderObserver = null;
    }
    this.plane.dispose(false, true);
    this.texture.dispose();
    this.material.dispose();
  }

  private syncSize(camera: Camera | null = this.scene.activeCamera): void {
    const baseSize = Math.max(this.baseWidth, this.baseHeight);
    if (!camera) {
      this.applyScaling(baseSize);
      return;
    }

    const world = this.plane.getAbsolutePosition();
    const distance = Vector3.Distance(camera.globalPosition, world);
    const size = resolveHoistLabelSize({
      distance,
      fov: camera.fov,
      orthographic: camera.mode === Camera.ORTHOGRAPHIC_CAMERA,
      baseSize,
    });
    this.applyScaling(size);
  }

  private applyScaling(size: number): void {
    const baseSize = Math.max(this.baseWidth, this.baseHeight);
    const factor = baseSize > 0 ? size / baseSize : 1;
    this.plane.scaling.set(this.baseWidth * factor, this.baseHeight * factor, 1);
    this.plane.position.y = this.offsetY + (this.baseHeight * (factor - 1)) / 2;
  }

  private redraw(): void {
    const ctx = this.texture.getContext() as CanvasRenderingContext2D;
    const { bound, selected } = this.style;
    /** 牌子边长的百分之一 */
    const u = TEXTURE_PX / 100;
    ctx.clearRect(0, 0, TEXTURE_PX, TEXTURE_PX);

    if (selected || !bound) {
      ctx.fillStyle = selected ? SELECTED_BG : EMPTY_BG;
      drawRoundedRect(ctx, 2 * u, 2 * u, 96 * u, 96 * u, 6 * u);
      ctx.fill();
    }
    if (!selected && !bound) {
      ctx.strokeStyle = TEXT_COLOR;
      ctx.lineWidth = 6 * u;
      ctx.setLineDash([17 * u, 11 * u]);
      drawRoundedRect(ctx, 5 * u, 5 * u, 90 * u, 90 * u, 5 * u);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.font = `700 ${Math.round(60 * u)}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const textArgs = [this.text, 50 * u, 51 * u, 86 * u] as const;
    if (bound && !selected) {
      ctx.strokeStyle = TEXT_OUTLINE;
      ctx.lineWidth = 14 * u;
      ctx.lineJoin = "round";
      ctx.strokeText(...textArgs);
    }
    ctx.fillStyle = selected ? SELECTED_TEXT : TEXT_COLOR;
    ctx.fillText(...textArgs);

    this.texture.update();
  }
}
