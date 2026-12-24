// @vitest-environment jsdom
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { THEME_FALLBACK } from "../engine/ThemeBridge";
import { setTemplateNativeSizeM } from "../loaders/model-native-size";
import { SceneObject } from "../objects/SceneObject";
import type { SceneObjectConfig } from "../types";
import { PickController } from "./PickController";

const VIEW = { width: 800, height: 600 };

const objectAt = (id: string, x: number, model?: SceneObjectConfig["model"]): SceneObjectConfig => ({
  id,
  shape: "cube",
  dimensions: { w: 1, h: 1, d: 1 },
  position: { x, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  model,
});

describe("在 3D 里点物体", () => {
  let engine: NullEngine;
  let scene: Scene;

  beforeEach(() => {
    engine = new NullEngine({
      renderWidth: VIEW.width, renderHeight: VIEW.height, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 4,
    });
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  /** 从正面看，依次点每个物体的正中，返回点中的物体 id */
  const pickEach = (objects: readonly SceneObject[]): (string | null)[] => {
    const camera = new FreeCamera("camera", new Vector3(0, 0, -20), scene);
    camera.setTarget(Vector3.Zero());
    // 和真界面一样，先画过一帧再点
    scene.render();
    const targets = objects.map(({ root }) => root);
    return objects.map(({ root }) => {
      const at = Vector3.Project(
        root.position,
        Matrix.IdentityReadOnly,
        camera.getTransformationMatrix(),
        camera.viewport.toGlobal(VIEW.width, VIEW.height),
      );
      const target = new PickController().pick(at.x, at.y, camera, targets);
      return target?.kind === "object" ? target.id : null;
    });
  };

  it("几个物体共用一个导入模型时，点哪个就选中哪个", () => {
    const template = new TransformNode("template", scene);
    MeshBuilder.CreateBox("body", { size: 1 }, scene).parent = template;
    // 加载模型时会在模板上记原始尺寸，克隆出来的物体都带着它
    setTemplateNativeSizeM(template, { w: 1, h: 1, d: 1 });
    template.setEnabled(false);
    const objects = [["灯架A", -4], ["灯架B", 0], ["威亚1", 4]].map(([id, x]) =>
      new SceneObject(objectAt(String(id), Number(x), { id: "truss" }), scene, THEME_FALLBACK, () => template));
    expect(pickEach(objects)).toEqual(["灯架A", "灯架B", "威亚1"]);
  });

  it("预设形状的物体各选各的", () => {
    const objects = [["左", -4], ["右", 4]].map(([id, x]) =>
      new SceneObject(objectAt(String(id), Number(x)), scene, THEME_FALLBACK));
    expect(pickEach(objects)).toEqual(["左", "右"]);
  });
});
