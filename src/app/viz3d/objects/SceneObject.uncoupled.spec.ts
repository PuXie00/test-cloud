// @vitest-environment jsdom
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { GreasedLineSimpleMaterial } from "@babylonjs/core/Materials/GreasedLine/greasedLineSimpleMaterial";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_FALLBACK } from "../engine/ThemeBridge";
import type { SceneObjectConfig } from "../types";
import { setTemplateNativeSizeM } from "../loaders/model-native-size";
import { DIMMED_VISIBILITY } from "./scene-object-dim";

const labels = vi.hoisted(() => [] as { visible: boolean }[]);

// 标签要 2D canvas 画字，测试环境没有：换成只记显隐的假标签
vi.mock("./HoistPointLabel", async () => {
  const { TransformNode: Node } = await import("@babylonjs/core/Meshes/transformNode");
  return {
    HoistPointLabel: class {
      readonly plane: InstanceType<typeof Node>;
      visible = true;
      constructor(scene: Scene) {
        this.plane = new Node("fake-label", scene);
        labels.push(this);
      }
      setText() {}
      setAppearance() {}
      setSpriteSize() {}
      setOffsetY() {}
      setVisible(visible: boolean) {
        this.visible = visible;
      }
      dispose() {
        this.plane.dispose();
      }
    },
  };
});

import { SceneObject } from "./SceneObject";

const BLUE = "#2286ee";

const whole: SceneObjectConfig = {
  id: "7",
  shape: "cube",
  dimensions: { w: 4, h: 0.5, d: 2 },
  position: { x: 0, y: 3, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: BLUE,
  hoistAxes: ["a", "b"].map((key, index) => ({
    key,
    mount: { x: index ? 1 : -1, y: 0.25, z: 0 },
    motorId: index ? null : "11",
    motorDisplayIndex: index ? null : 1,
  })) as unknown as SceneObjectConfig["hoistAxes"],
  showHoistPoints: false,
};
/** 控制页看到的未耦合物体 */
const apart: SceneObjectConfig = { ...whole, uncoupled: true, showHoistPoints: true, hoistLabels: "none" };

describe("SceneObject 未耦合外观", () => {
  let engine: NullEngine;
  let scene: Scene;

  const outline = () => scene.getMeshByName("viz3d-uncoupled-outline");
  const shell = () => scene.getMeshByName("viz3d-uncoupled-shell");
  const outlineColor = () => (outline()!.material as GreasedLineSimpleMaterial).color?.toHexString().toLowerCase();
  const eyeColors = () =>
    scene.meshes.filter((mesh) => mesh.name === "viz3d-hoist-eye")
      .map((mesh) => (mesh.material as StandardMaterial).diffuseColor.toHexString().toLowerCase());

  beforeEach(() => {
    labels.length = 0;
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("机身淡成玻璃、棱线和绑了电机的吊环用物体颜色、不带编号；耦合后恢复实心", () => {
    const object = new SceneObject(whole, scene, THEME_FALLBACK);
    expect(object.getBodyMesh().visibility).toBe(1);
    expect(outline()).toBeNull();

    object.applyConfig(apart);
    expect(object.getBodyMesh().visibility).toBeLessThan(0.3);
    expect(outlineColor()).toBe(BLUE);
    expect(outline()!.isPickable).toBe(false);
    expect(shell()).toBeNull();
    expect(eyeColors()).toEqual([BLUE, "#6b777c"]);
    expect(labels.map(({ visible }) => visible)).toEqual([false, false]);

    object.applyConfig(whole);
    expect(object.getBodyMesh().visibility).toBe(1);
    expect(outline()).toBeNull();
    expect(eyeColors()).toEqual([]);
  });

  it("搭建页的吊环都带编号，调试标签里只有没绑电机的带；预览调色时棱线跟着变，形状没变就沿用原来的线", () => {
    const object = new SceneObject({ ...apart, hoistLabels: undefined }, scene, THEME_FALLBACK);
    expect(labels.map(({ visible }) => visible)).toEqual([true, true]);
    object.applyConfig({ ...apart, hoistLabels: "unbound" });
    expect(labels.map(({ visible }) => visible)).toEqual([false, true]);
    const line = outline();
    object.previewColor("#d0bd03");
    expect(outlineColor()).toBe("#d0bd03");
    object.previewColor(null);
    expect(outlineColor()).toBe(BLUE);
    object.applyConfig({ ...apart, position: { x: 1, y: 2, z: 3 } });
    expect(outline()).toBe(line);
    object.applyConfig({ ...apart, dimensions: { w: 2, h: 0.5, d: 2 } });
    expect(outline()).not.toBe(line);
    expect(line!.isDisposed()).toBe(true);
    expect(object.getBodyMesh().visibility).toBeLessThan(0.3);
  });

  it("耦合的整机只露出点名的那台电机的吊点，报警的变红、不画行程", () => {
    const alarmed: SceneObjectConfig = { ...whole, showHoistPoints: true, hoistLabels: "none", hoistMotorIds: ["11"] };
    const object = new SceneObject(alarmed, scene, THEME_FALLBACK);
    object.applyHoistTravel(new Map([
      ["11", { motorId: "11", axisKind: "linear", direction: "forward", position: null, state: "alarm" }],
    ]));
    expect(eyeColors()).toEqual(["#ff5449"]);
    expect(scene.getMeshByName("viz3d-hoist-live-line")!.isEnabled()).toBe(false);
    expect(object.getHoistTravelEnds("11")?.hoist).toEqual({ x: -1, y: 3.25, z: 0 });
    expect(object.getHoistTravelEnds("12")).toBeUndefined();

    object.applyConfig(whole);
    expect(eyeColors()).toEqual([]);
    expect(object.getHoistTravelEnds("11")).toBeUndefined();
  });

  it("不在当前动作里而变淡时，棱线也压暗", () => {
    const object = new SceneObject(apart, scene, THEME_FALLBACK);
    const { r, g, b } = (outline()!.material as GreasedLineSimpleMaterial).color!;
    object.setDimmed(true);
    const dimmed = (outline()!.material as GreasedLineSimpleMaterial).color!;
    expect([dimmed.r, dimmed.g, dimmed.b]).toEqual([r, g, b].map((value) => value * DIMMED_VISIBILITY));
    object.setDimmed(false);
    expect(outlineColor()).toBe(BLUE);
  });

  it("导入模型外面套一个同尺寸的玻璃盒，只描盒子的棱", () => {
    const template = new TransformNode("template", scene);
    MeshBuilder.CreateBox("truss", { width: 2, height: 1, depth: 1 }, scene).parent = template;
    setTemplateNativeSizeM(template, { w: 2, h: 1, d: 1 });
    template.setEnabled(false);
    const object = new SceneObject(
      { ...apart, model: { id: "m1" } }, scene, THEME_FALLBACK, (id) => (id === "m1" ? template : undefined),
    );
    const { minimum, maximum } = shell()!.getBoundingInfo();
    // 模型按配置的宽等比缩放，盒子跟着模型实际大小，不是配置的 4 × 0.5 × 2
    expect(maximum.subtract(minimum).asArray().map((value) => Number(value.toFixed(3)))).toEqual([4, 2, 2]);
    expect(outline()).not.toBeNull();
    const body = object.getVisualRoot().getChildMeshes(false);
    expect(body.length).toBeGreaterThan(0);
    for (const mesh of body) expect(mesh.visibility).toBeCloseTo(0.3);
  });

  it("销毁物体时棱线、玻璃盒和它们的材质一起清掉", () => {
    const before = [scene.meshes.length, scene.materials.length];
    const object = new SceneObject(apart, scene, THEME_FALLBACK);
    expect(outline()).not.toBeNull();
    object.dispose();
    expect([scene.meshes.length, scene.materials.length]).toEqual(before);
  });
});
