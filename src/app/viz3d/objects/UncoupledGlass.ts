import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Color3 } from "@babylonjs/core/Maths/math.color";
import { CreateGreasedLine } from "@babylonjs/core/Meshes/Builders/greasedLineBuilder";
import { GreasedLineSimpleMaterial } from "@babylonjs/core/Materials/GreasedLine/greasedLineSimpleMaterial";
import { GreasedLineMeshMaterialType } from "@babylonjs/core/Materials/GreasedLine/greasedLineMaterialInterfaces";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { applyMaterialBaseColor, createLitStandardMaterial } from "../materials/pbr-material";
import type { Disposable, Vec3 } from "../types";
import type { Dimensions } from "./PresetGeometry";

/** 屏幕像素，镜头拉远也看得清形状 */
const OUTLINE_WIDTH = 2;
const SHELL_ALPHA = 0.12;

export type UncoupledGlassShape = {
  /** 形状没变时沿用已有的线 */
  key: string;
  outline: () => Vec3[][];
  /** 外面套的玻璃盒；预设形状的机身自己就是玻璃，不用套 */
  shell: Dimensions | null;
};

/** 未耦合物体的玻璃外观：棱线（和导入模型的外盒）用物体颜色，机身本身由 SceneObject 变淡 */
export class UncoupledGlass implements Disposable {
  private key: string | null = null;
  private outline: Mesh | null = null;
  private shell: Mesh | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly parent: TransformNode,
  ) {}

  show(shape: UncoupledGlassShape, color: Color3): void {
    if (this.key !== shape.key) {
      this.hide();
      this.key = shape.key;
      this.outline = this.createOutline(shape.outline(), color);
      this.shell = shape.shell && this.createShell(shape.shell, color);
      return;
    }
    if (this.outline?.material instanceof GreasedLineSimpleMaterial) this.outline.material.setColor(color);
    if (this.shell) applyMaterialBaseColor(this.shell.material as StandardMaterial, color);
  }

  hide(): void {
    this.outline?.dispose(false, true);
    this.shell?.dispose(false, true);
    this.outline = null;
    this.shell = null;
    this.key = null;
  }

  dispose(): void {
    this.hide();
  }

  private createOutline(paths: readonly Vec3[][], color: Color3): Mesh {
    const outline = CreateGreasedLine(
      "viz3d-uncoupled-outline",
      { points: paths.map((path) => path.map(({ x, y, z }) => new Vector3(x, y, z))) },
      {
        width: OUTLINE_WIDTH,
        sizeAttenuation: true,
        color,
        materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE,
        createAndAssignMaterial: true,
      },
      this.scene,
    ) as Mesh;
    return this.attach(outline);
  }

  private createShell({ w, h, d }: Dimensions, color: Color3): Mesh {
    const shell = MeshBuilder.CreateBox("viz3d-uncoupled-shell", { width: w, height: h, depth: d }, this.scene);
    shell.material = createLitStandardMaterial({
      scene: this.scene,
      name: "viz3d-uncoupled-shell-mat",
      color,
      alpha: SHELL_ALPHA,
      backFaceCulling: false,
    });
    return this.attach(shell);
  }

  /** 只是外观：不参与点选、测量，也不进物体的包围盒（包围盒只算 visual） */
  private attach(mesh: Mesh): Mesh {
    mesh.parent = this.parent;
    mesh.isPickable = false;
    mesh.receiveShadows = false;
    return mesh;
  }
}
