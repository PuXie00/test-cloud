// @vitest-environment jsdom
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { GreasedLineSimpleMaterial } from "@babylonjs/core/Materials/GreasedLine/greasedLineSimpleMaterial";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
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
const offline: SceneObjectConfig = { ...whole, offline: true };

/** 往白里提亮后的物体颜色：未耦合是亮边，离线只提一点 */
const brightened = (hex: string, white: number) =>
  Color3.Lerp(Color3.FromHexString(hex), Color3.White(), white).toHexString().toLowerCase();
const UNCOUPLED_LINE = brightened(BLUE, 0.5);
const OFFLINE_LINE = brightened(BLUE, 0.2);

describe("SceneObject 未耦合、离线外观", () => {
  let engine: NullEngine;
  let scene: Scene;

  const outline = () => scene.getMeshByName("viz3d-body-outline");
  const shell = () => scene.getMeshByName("viz3d-body-shell");
  const outlineColor = () => (outline()!.material as GreasedLineSimpleMaterial).color?.toHexString().toLowerCase();
  const marker = () => scene.getMeshByName("viz3d-front-marker")!;
  const bodyMaterial = (object: SceneObject) => object.getBodyMesh().material as PBRMaterial;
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

  it("机身淡成亮玻璃、棱线提亮、绑了电机的吊环用物体颜色、不带编号；耦合后恢复实心", () => {
    const object = new SceneObject(whole, scene, THEME_FALLBACK);
    expect(object.getBodyMesh().visibility).toBe(1);
    expect(outline()).toBeNull();

    object.applyConfig(apart);
    expect(object.getBodyMesh().visibility).toBeLessThan(0.3);
    expect(marker().visibility).toBeGreaterThan(object.getBodyMesh().visibility);
    // 里外两面都画、自带一点光，背光的面才不会融进背景
    expect(bodyMaterial(object).backFaceCulling).toBe(false);
    expect(bodyMaterial(object).emissiveColor.b).toBeGreaterThan(0);
    expect(outlineColor()).toBe(UNCOUPLED_LINE);
    expect(outline()!.isPickable).toBe(false);
    expect(shell()).toBeNull();
    expect(eyeColors()).toEqual([BLUE, "#6b777c"]);
    expect(labels.map(({ visible }) => visible)).toEqual([false, false]);

    object.applyConfig(whole);
    expect([object.getBodyMesh().visibility, marker().visibility]).toEqual([1, 1]);
    expect(bodyMaterial(object).backFaceCulling).toBe(true);
    expect(bodyMaterial(object).emissiveColor.equals(Color3.Black())).toBe(true);
    expect(outline()).toBeNull();
    expect(eyeColors()).toEqual([]);
  });

  it("离线只剩虚线空壳：不画里侧、不发光，颜色还认得出；重新连上恢复实心", () => {
    const object = new SceneObject(apart, scene, THEME_FALLBACK);
    const solidEdges = outline()!;
    const solidVertices = solidEdges.getTotalVertices();

    object.applyConfig(offline);
    expect(object.getBodyMesh().visibility).toBeLessThan(0.3);
    expect(marker().visibility).toBeGreaterThan(object.getBodyMesh().visibility);
    expect(bodyMaterial(object).backFaceCulling).toBe(true);
    expect(bodyMaterial(object).emissiveColor.equals(Color3.Black())).toBe(true);
    expect(outlineColor()).toBe(OFFLINE_LINE);
    // 实线换成虚线：每条棱断成几段，顶点多出来
    expect(solidEdges.isDisposed()).toBe(true);
    expect(outline()!.getTotalVertices()).toBeGreaterThan(solidVertices * 2);
    expect(eyeColors()).toEqual([]);

    object.applyConfig(whole);
    expect(object.getBodyMesh().visibility).toBe(1);
    expect(outline()).toBeNull();
  });

  it("搭建页的吊环都带编号，调试标签里只有没绑电机的带；预览调色时棱线跟着变，形状没变就沿用原来的线", () => {
    const object = new SceneObject({ ...apart, hoistLabels: undefined }, scene, THEME_FALLBACK);
    expect(labels.map(({ visible }) => visible)).toEqual([true, true]);
    object.applyConfig({ ...apart, hoistLabels: "unbound" });
    expect(labels.map(({ visible }) => visible)).toEqual([false, true]);
    const line = outline();
    object.previewColor("#d0bd03");
    expect(outlineColor()).toBe(brightened("#d0bd03", 0.5));
    object.previewColor(null);
    expect(outlineColor()).toBe(UNCOUPLED_LINE);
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

  it.each([
    ["未耦合", apart, UNCOUPLED_LINE],
    ["离线", offline, OFFLINE_LINE],
  ])("%s的不在当前动作里而变淡时，棱线也压暗", (_, config, line) => {
    const object = new SceneObject(config, scene, THEME_FALLBACK);
    const { r, g, b } = (outline()!.material as GreasedLineSimpleMaterial).color!;
    object.setDimmed("dimmed");
    const dimmed = (outline()!.material as GreasedLineSimpleMaterial).color!;
    expect([dimmed.r, dimmed.g, dimmed.b]).toEqual([r, g, b].map((value) => value * DIMMED_VISIBILITY));
    object.setDimmed(null);
    expect(outlineColor()).toBe(line);
  });

  it("导入模型外面套一个同尺寸的玻璃盒，只描盒子的棱；离线时盒子只剩虚线", () => {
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
    for (const mesh of body) expect(mesh.visibility).toBeCloseTo(0.45);

    object.applyConfig({ ...offline, model: { id: "m1" } });
    expect(shell()).toBeNull();
    const line = outline()!.getBoundingInfo();
    expect(line.maximum.subtract(line.minimum).asArray().map((value) => Number(value.toFixed(3)))).toEqual([4, 2, 2]);
    for (const mesh of body) expect(mesh.visibility).toBeLessThan(0.3);
  });

  it("销毁物体时棱线、玻璃盒和它们的材质一起清掉", () => {
    const before = [scene.meshes.length, scene.materials.length];
    const object = new SceneObject(apart, scene, THEME_FALLBACK);
    expect(outline()).not.toBeNull();
    object.dispose();
    expect([scene.meshes.length, scene.materials.length]).toEqual(before);
  });
});
