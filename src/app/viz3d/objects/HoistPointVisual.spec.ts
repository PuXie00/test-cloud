import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hexToColor3 } from "../babylon/utils";
import { resolveHoistTravel } from "../telemetry/hoist-travel";

const { labels } = vi.hoisted(() => ({ labels: [] as { offsetY: number }[] }));

// 标签要 2D canvas 画字，测试环境没有：换成只记位置的假标签
vi.mock("./HoistPointLabel", async () => {
  const { TransformNode: Node } = await import("@babylonjs/core/Meshes/transformNode");
  return {
    HoistPointLabel: class {
      readonly plane: InstanceType<typeof Node>;
      offsetY = 0;
      constructor(scene: Scene) {
        this.plane = new Node("fake-label", scene);
        labels.push(this);
      }
      setText() {}
      setAppearance() {}
      setVisible() {}
      setSpriteSize() {}
      setOffsetY(y: number) {
        this.offsetY = y;
      }
      dispose() {
        this.plane.dispose();
      }
    },
  };
});

import { HoistPointVisual } from "./HoistPointVisual";

const SCALE = 0.2;

describe("HoistPointVisual", () => {
  let engine: NullEngine;
  let scene: Scene;
  let visual: HoistPointVisual;

  const mesh = (name: string) => scene.getMeshByName(name)!;
  const colorOf = (name: string) => (mesh(name).material as StandardMaterial).diffuseColor;
  const hex = (name: string) => colorOf(name).toHexString().toLowerCase();
  const eye = () => hex("viz3d-hoist-eye");
  const label = () => labels[labels.length - 1]!;

  beforeEach(() => {
    labels.length = 0;
    engine = new NullEngine();
    scene = new Scene(engine);
    visual = new HoistPointVisual(scene, SCALE);
    visual.root.parent = new TransformNode("object", scene);
  });

  afterEach(() => {
    visual.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("is a dark base with a stem and an upright lifting eye, scaled as a whole", () => {
    expect(visual.geometryRoot.scaling.asArray()).toEqual([SCALE, SCALE, SCALE]);
    expect(mesh("viz3d-hoist-eye").rotation.x).toBeCloseTo(Math.PI / 2);
    expect(colorOf("viz3d-hoist-base").equals(hexToColor3(0x262d30))).toBe(true);
    for (const name of ["viz3d-hoist-base", "viz3d-hoist-stem", "viz3d-hoist-eye"]) {
      expect(mesh(name).isPickable).toBe(true);
      expect(mesh(name).parent).toBe(visual.geometryRoot);
    }
  });

  it("绑了电机的吊环是浅色，没绑的是暗灰；青色不用来表示绑定", () => {
    expect(eye()).toBe("#6b777c");
    visual.setBound(true, null);
    expect(eye()).toBe("#dee3e6");
    expect(colorOf("viz3d-hoist-stem")).toBe(colorOf("viz3d-hoist-eye"));
    expect(mesh("viz3d-hoist-halo").isEnabled()).toBe(false);
  });

  it("选中时吊环变青、底下多一圈青色；三屏里只是在看属性的，圈是浅色、吊环不变", () => {
    visual.setBound(true, "selected");
    expect(eye()).toBe("#4cd6fb");
    expect(mesh("viz3d-hoist-halo").isEnabled()).toBe(true);
    expect(hex("viz3d-hoist-halo")).toBe("#4cd6fb");
    expect(mesh("viz3d-hoist-halo").isPickable).toBe(false);

    visual.setBound(true, "inspected");
    expect(eye()).toBe("#dee3e6");
    expect(hex("viz3d-hoist-halo")).toBe("#dee3e6");

    visual.setBound(true, null);
    expect(mesh("viz3d-hoist-halo").isEnabled()).toBe(false);
  });

  it("未耦合时绑了电机的吊环用物体颜色，没绑的仍是灰的，取消后换回来", () => {
    visual.setObjectColor("#d0bd03");
    expect(eye()).toBe("#6b777c");
    visual.setBound(true, null);
    expect(eye()).toBe("#d0bd03");
    visual.setObjectColor(null);
    expect(eye()).toBe("#dee3e6");
  });

  it("位置线静止时浅灰、在动时绿、报警时红；报警的吊环也变红，选中也盖不住", () => {
    visual.setBound(true, null);
    visual.setTravel(resolveHoistTravel("linear", 300, "forward"));
    expect(hex("viz3d-hoist-live-ring")).toBe("#b4bfc4");
    expect(mesh("viz3d-hoist-live-ring").renderOutline).toBe(true);

    visual.setMotorState("moving");
    expect(hex("viz3d-hoist-live-line")).toBe("#4ade80");
    expect(eye()).toBe("#dee3e6");

    visual.setMotorState("alarm");
    visual.setBound(true, "selected");
    expect(hex("viz3d-hoist-live-ring")).toBe("#ff5449");
    expect(eye()).toBe("#ff5449");
    expect(hex("viz3d-hoist-halo")).toBe("#4cd6fb");

    visual.setMotorState("idle");
    expect(eye()).toBe("#4cd6fb");
  });

  it("没有行程时报警的吊点也画在最上层，从物体背面看得到", () => {
    visual.setMotorState("alarm");
    expect(mesh("viz3d-hoist-eye").renderingGroupId).toBe(1);
    visual.setMotorState("idle");
    expect(mesh("viz3d-hoist-eye").renderingGroupId).toBe(0);
  });

  it("牌子挂的那一头：往下走时在线头上，没有行程或往上走时不低于吊环顶", () => {
    (visual.root.parent as TransformNode).position.set(1, 5, 2);
    const ringTop = 5 + 1.075 * SCALE;
    expect(visual.getTravelEnds().hoist).toEqual({ x: 1, y: 5, z: 2 });
    expect(visual.getTravelEnds().end.y).toBeCloseTo(ringTop);
    visual.setTravel({ kind: "linear", lift: -0.3 });
    expect(visual.getTravelEnds().end.y).toBeCloseTo(4.7);
    visual.setTravel({ kind: "linear", lift: 0.05 });
    expect(visual.getTravelEnds().end.y).toBeCloseTo(ringTop);
    visual.setTravel({ kind: "linear", lift: 0.8 });
    expect(visual.getTravelEnds().end.y).toBeCloseTo(5.8);
  });

  it("runs a line down to a ring at the live position and leaves the label above the hoist", () => {
    const restY = label().offsetY;
    visual.setTravel({ kind: "linear", lift: -0.3 });
    expect(mesh("viz3d-hoist-live-line").isEnabled()).toBe(true);
    expect(mesh("viz3d-hoist-live-line").scaling.y).toBeCloseTo(0.3);
    expect(mesh("viz3d-hoist-live-line").position.y).toBeCloseTo(-0.15);
    expect(mesh("viz3d-hoist-live-ring").getAbsolutePosition().y).toBeCloseTo(-0.3);
    expect(label().offsetY).toBe(restY);
  });

  it("lifts the label above the ring when the live position is higher than the label", () => {
    const restY = label().offsetY;
    visual.setTravel({ kind: "linear", lift: 0.05 });
    expect(label().offsetY).toBe(restY);
    visual.setTravel({ kind: "linear", lift: 0.6 });
    expect(label().offsetY).toBeCloseTo(0.6 + 0.75 * SCALE);
    visual.setTravel(null);
    expect(label().offsetY).toBe(restY);
  });

  it("shows the dial instead of the line for an endless rotation axis", () => {
    visual.setTravel(resolveHoistTravel("rotary", 90, "forward"));
    expect(mesh("viz3d-hoist-dial-ring").isEnabled()).toBe(true);
    expect(mesh("viz3d-hoist-live-line").isEnabled()).toBe(false);
    expect(colorOf("viz3d-hoist-dial-needle")).toBe(colorOf("viz3d-hoist-dial-ring"));
  });

  it("puts the whole hoist on top while debugging and back afterwards", () => {
    visual.setTravel({ kind: "linear", lift: 0.2 });
    expect(mesh("viz3d-hoist-eye").renderingGroupId).toBe(1);
    expect(mesh("viz3d-hoist-live-ring").renderingGroupId).toBe(1);
    visual.setTravel(null);
    expect(mesh("viz3d-hoist-eye").renderingGroupId).toBe(0);
    expect(mesh("viz3d-hoist-live-line").isEnabled()).toBe(false);
    expect(mesh("viz3d-hoist-dial-ring").isEnabled()).toBe(false);
  });

  it("keeps the live marker and dial out of picking", () => {
    for (const name of ["viz3d-hoist-live-line", "viz3d-hoist-live-ring", "viz3d-hoist-dial-ring"]) {
      expect(mesh(name).isPickable).toBe(false);
    }
  });

  it("releases every mesh and material", () => {
    const meshesBefore = scene.meshes.length;
    const materialsBefore = scene.materials.length;
    visual.dispose();
    expect(scene.meshes.length).toBeLessThan(meshesBefore);
    expect(scene.getMeshByName("viz3d-hoist-eye")).toBeNull();
    expect(scene.materials.length).toBe(materialsBefore - 5);
    // afterEach 再释放一次也不报错
  });
});
