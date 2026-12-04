import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, describe, expect, it } from "vitest";
import { getNodeMetadata, hexToColor3 } from "../babylon/utils";
import { THEME_FALLBACK } from "../engine/ThemeBridge";
import { SceneObject } from "../objects/SceneObject";
import { SceneObjectRegistry } from "../objects/SceneObjectRegistry";
import { testObject } from "../pose-handles/pose-handle-test-utils";
import type { SceneObjectConfig } from "../types";
import { GoShadowController } from "./GoShadowController";
import { SetupMotionRangeController } from "./SetupMotionRangeController";

describe("SetupMotionRangeController", () => {
  let engine: NullEngine;
  let scene: Scene;

  afterEach(() => {
    scene?.dispose();
    engine?.dispose();
  });

  const setup = (...configs: SceneObjectConfig[]) => {
    engine = new NullEngine();
    scene = new Scene(engine);
    const registry = new SceneObjectRegistry(scene, (config) => new SceneObject(config, scene, THEME_FALLBACK));
    registry.sync(configs);
    const getHandle = (id: string) => registry.get(id);
    const getMountParent = (id: string) => registry.getMountParent(id);
    const controller = new SetupMotionRangeController(scene, getHandle, THEME_FALLBACK, getMountParent);
    return { registry, controller, getHandle, getMountParent };
  };

  const pivotOf = (id: string) => scene.getTransformNodeByName(`viz3d-setup-range-${id}-pivot`)!;
  const heightOf = (id: string) => {
    const pivot = pivotOf(id);
    pivot.computeWorldMatrix(true);
    return pivot.getAbsolutePosition().y;
  };

  it("animates and holds the configured lift limits without moving the model or its existing GO shadow", () => {
    const config = testObject("singlePointMove", { runDirection: 2 }, { id: "hoist", name: "吊杆" });
    const { controller, getHandle, getMountParent } = setup(config);
    const go = new GoShadowController(scene, getHandle, THEME_FALLBACK, getMountParent);
    go.set([{ objectId: "hoist", target: { v1: 1800 } }]);
    const goPivot = go.attachmentPivotOf("hoist")!;
    const range = { objectId: "hoist", axis: "v1", min: 100, max: 1100 } as const;
    controller.set([range]);

    expect(controller.update(100)).toEqual([{ ...range, name: "吊杆", unit: "mm", phase: "min" }]);
    expect(heightOf("hoist")).toBeCloseTo(config.position.y + 0.1);
    const pivot = pivotOf("hoist");
    const previewMeshes = pivot.getChildMeshes();
    const previewMarker = previewMeshes.find((mesh) => getNodeMetadata(mesh, "viz3dFrontMarker") === true);
    const previewMesh = previewMeshes.find((mesh) => mesh !== previewMarker);
    const sourceMarker = getHandle("hoist")?.getVisualRoot().getChildMeshes().find(
      (mesh) => getNodeMetadata(mesh, "viz3dFrontMarker") === true,
    );
    const sourceMarkerMaterial = sourceMarker?.material;
    const goMaterial = goPivot.getChildMeshes()[0]?.material;
    expect(previewMesh?.isPickable).toBe(false);
    expect(previewMesh?.material).toMatchObject({
      alpha: goMaterial?.alpha,
      diffuseColor: hexToColor3(THEME_FALLBACK.secondary),
    });
    expect(previewMarker?.material).toBe(previewMesh?.material);
    expect(previewMarker?.material).not.toBe(sourceMarkerMaterial);
    expect(scene.getMeshByName("viz3d-setup-range-line-hoist")).toBeNull();

    expect(controller.update(1275)[0]?.phase).toBe("toMax");
    expect(heightOf("hoist")).toBeCloseTo(config.position.y + 0.6);
    expect(controller.update(2200)[0]?.phase).toBe("max");
    expect(heightOf("hoist")).toBeCloseTo(config.position.y + 1.1);
    expect(controller.update(3275)[0]?.phase).toBe("toMin");
    expect(heightOf("hoist")).toBeCloseTo(config.position.y + 0.6);
    expect(pivotOf("hoist")).toBe(pivot);
    expect(getHandle("hoist")?.object3d.position.y).toBeCloseTo(config.position.y);

    controller.set([]);
    expect(pivot.isDisposed()).toBe(true);
    expect(controller.update(3500)).toEqual([]);
    expect(go.attachmentPivotOf("hoist")).toBe(goPivot);
    expect(goPivot.isDisposed()).toBe(false);
    expect(scene.getMeshByName("viz3d-go-shadow-line-hoist")).not.toBeNull();
    expect(scene.materials).toContain(sourceMarkerMaterial);
    go.dispose();
  });

  it("retains a real endpoint orientation and reports the full authored angle range for a multi-turn rotation", () => {
    const config = testObject("continuousRotation", {}, { id: "turntable" });
    const { controller } = setup(config);
    controller.set([{ objectId: "turntable", axis: "v1", min: 10, max: 810 }]);
    controller.update(0);
    const directionAt = (now: number) => {
      controller.update(now);
      return Vector3.TransformNormal(Vector3.Forward(), pivotOf("turntable").computeWorldMatrix(true));
    };

    // 动画把 800° 缩为 440°，中点为 230°，上限物理朝向仍为 90°。
    expect(directionAt(1175).z).toBeCloseTo(Math.cos(230 * Math.PI / 180));
    expect(directionAt(2100).z).toBeCloseTo(0);
    expect(controller.update(2150)[0]).toMatchObject({ min: 10, max: 810, unit: "°", phase: "max" });
    controller.dispose();
  });

  it("sweeps the multi-point swing direction with a legal tilt while leaving the source model level", () => {
    const config = testObject("multiPointSwing", {}, { id: "swing" });
    const { controller, getHandle } = setup(config);
    const range = { objectId: "swing", axis: "v3", min: 0, max: 90 } as const;
    const swingCases = [
      { min: -45, max: 45, expected: 30 },
      { min: -18, max: -4, expected: -18 },
      { min: 45, max: 50, expected: 45 },
      { min: 0, max: 0, expected: 0 },
    ];

    swingCases.forEach(({ min, max, expected }, index) => {
      const now = 3000 * index;
      controller.set([{ ...range, swingRange: { min, max } }]);
      expect(controller.update(now)[0]).toMatchObject({ ...range, unit: "°", phase: "min" });
      const pivot = pivotOf("swing");
      const tilt = Math.sin(expected * Math.PI / 180);
      const lower = Vector3.TransformNormal(Vector3.Up(), pivot.computeWorldMatrix(true));
      expect(lower.x).toBeCloseTo(0);
      expect(lower.z).toBeCloseTo(tilt);

      expect(controller.update(now + 2000)[0]?.phase).toBe("max");
      const upper = Vector3.TransformNormal(Vector3.Up(), pivot.computeWorldMatrix(true));
      expect(upper.x).toBeCloseTo(-tilt);
      expect(upper.z).toBeCloseTo(0);
    });

    const actualPivot = getHandle("swing")!.attachmentPivot;
    const actualUp = Vector3.TransformNormal(Vector3.Up(), actualPivot.computeWorldMatrix(true));
    expect(actualUp.equals(Vector3.Up())).toBe(true);
    controller.dispose();
  });

  it("remains at a single limit when both configured limits coincide", () => {
    const config = testObject("singlePointMove", { runDirection: 2 }, { id: "fixed" });
    const { controller } = setup(config);
    controller.set([{ objectId: "fixed", axis: "v1", min: 500, max: 500 }]);
    controller.update(0);
    expect(controller.update(1200)[0]?.phase).toBe("min");
    expect(heightOf("fixed")).toBeCloseTo(config.position.y + 0.5);
    controller.dispose();
  });

  it("attaches a child preview to another preview and leaves unknown or invalid targets hidden", () => {
    const truss = testObject("singlePointMove", { runDirection: 2 }, { id: "parent", position: { x: 0, y: 6, z: 0 } });
    const lamp = testObject("singlePointMove", { runDirection: 2 }, {
      id: "child", parentId: "parent", position: { x: 0, y: -1, z: 0 },
    });
    const { controller, registry } = setup(truss, lamp);
    const range = { axis: "v1", min: 0, max: 1000 } as const;
    const child = { ...range, objectId: "child" };
    controller.set([
      { ...range, objectId: "parent" },
      child,
      { ...range, objectId: "unknown" },
      { ...range, objectId: "invalid", max: Number.NaN },
    ]);
    expect(controller.update(0).map(({ objectId }) => objectId)).toEqual(["parent", "child"]);
    controller.update(2000);
    const childPivot = pivotOf("child");
    expect(heightOf("child")).toBeCloseTo(7);
    expect(childPivot.parent?.parent).toBe(pivotOf("parent"));

    controller.set([child]);
    expect(childPivot.isDisposed()).toBe(false);
    controller.update(2200);
    expect(heightOf("child")).toBeCloseTo(5);
    expect(childPivot.parent?.parent).toBe(registry.get("parent")?.attachmentPivot);

    registry.sync([truss, { ...lamp, dimensions: { ...lamp.dimensions, w: 4 } }]);
    controller.update(2400);
    expect(childPivot.isDisposed()).toBe(true);
    expect(pivotOf("child")).not.toBe(childPivot);
    controller.dispose();
  });
});
