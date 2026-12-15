import { describe, expect, it } from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { hydrateSetupFromDocument } from "@/app/project/setup-hydrate";
import { persistSetupFromWizard, type WizardSetupState } from "@/app/project/setup-persist";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { assertProjectDocumentStructure, readStoredProjectDocument } from "@/app/project/project-document-assert";
import type { ControlledObject, MountLayout } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { distributeMounts } from "../components/right-sidebar/config-wizard/multi-point-axes/multi-point-axes-distribute";
import { applyMultiPointAxesConfiguration, changeObjectControlType } from "./setup-operations";
import { analyzeControlTypeChangeImpact, applyControlTypeChange } from "./control-type-change";
import { buildModelParamPayload } from "./model-csocket-payload";

const objectOf = (overrides: Partial<ControlledObject>): ControlledObject => ({
  id: 1,
  name: "O",
  controlType: "singlePointMove",
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  motionParams: { h: { ...MOTION_DEFAULTS.move } },
  maxAxisVelocity: 200,
  pulleyDistance: 0,
  modelRunDirection: 1,
  axes: [{ key: "0", custom: false, mount: { x: 0, z: 0 } }],
  params: {},
  ...overrides,
});

const stateOf = (object: ControlledObject): WizardSetupState => ({
  plcs: [],
  motors: [],
  objects: [object],
});

const changed = (object: ControlledObject, controlType: ControlledObject["controlType"]) =>
  changeObjectControlType(stateOf(object), object.id, controlType).objects[0]!;

describe("changeObjectControlType motionParams", () => {
  it("resets h to defaults when its kind changes between move and rotation", () => {
    const next = changed(
      objectOf({
        motionParams: { h: { ...MOTION_DEFAULTS.move, maxAngle: 8000, speed: 120 } },
        motionSpeedControl: { speedRatio: 1, overrides: { h: { enabled: true, speed: 120 } } },
      }),
      "singlePointRotation",
    );
    expect(next.motionParams).toEqual({ h: MOTION_DEFAULTS.rotation });
    expect(next.motionSpeedControl).toEqual({ speedRatio: 1, overrides: {} });
  });

  it("keeps h when the kind stays move, and adds defaults for new axes", () => {
    const h = { ...MOTION_DEFAULTS.move, maxAngle: 8000 };
    const next = changed(objectOf({ motionParams: { h } }), "dualTiltFourPointSwing");
    expect(next.motionParams).toEqual({ h, p: MOTION_DEFAULTS.swingX, y: MOTION_DEFAULTS.swingY });
  });

  it.each([
    { from: "multiPointSwing", to: "dualTiltFourPointSwing", oldKind: "yawY", newKind: "swingY", oldMax: 720 },
    { from: "dualTiltFourPointSwing", to: "multiPointSwing", oldKind: "swingY", newKind: "yawY", oldMax: 9 },
  ] as const)("resets y when switching from $oldKind to $newKind and keeps h and p", ({
    from, to, oldKind, newKind, oldMax,
  }) => {
    const motionParams = {
      h: { ...MOTION_DEFAULTS.move, maxAngle: 8000 },
      p: { ...MOTION_DEFAULTS.swingX, maxAngle: 12, defaultMaxVelocity: 4 },
      y: { ...MOTION_DEFAULTS[oldKind], maxAngle: oldMax, defaultMaxVelocity: 5 },
    };
    const pOverride = { enabled: true, speed: 3 };
    const next = changed(
      objectOf({
        controlType: from,
        motionParams,
        motionSpeedControl: { speedRatio: 1, overrides: { p: pOverride, y: { enabled: true, speed: 1 } } },
      }),
      to,
    );
    expect(next.motionParams).toEqual({
      ...motionParams,
      y: MOTION_DEFAULTS[newKind],
    });
    expect(next.motionSpeedControl).toEqual({ speedRatio: 1, overrides: { p: pOverride } });
  });

  it("drops axes the new control type does not have", () => {
    const next = changed(
      objectOf({
        controlType: "dualTiltFourPointSwing",
        motionParams: {
          h: { ...MOTION_DEFAULTS.move },
          p: { ...MOTION_DEFAULTS.swingX },
        },
        motionSpeedControl: { speedRatio: 1, overrides: { p: { enabled: true, speed: 2 } } },
      }),
      "singlePointMove",
    );
    expect(Object.keys(next.motionParams ?? {})).toEqual(["h"]);
    expect(next.motionSpeedControl?.overrides).toEqual({});
  });
});

describe("changeObjectControlType per-type params", () => {
  it("clamps kept strokes into the new type's range", () => {
    const next = changed(
      objectOf({
        controlType: "multiLevelHoist",
        motionParams: { h: { ...MOTION_DEFAULTS.move, minAngle: -800, maxAngle: 3000 } },
      }),
      "singlePointMove",
    );
    expect(next.motionParams?.h).toMatchObject({ minAngle: 0, maxAngle: 3000 });
  });

  it("adds the multi-level config when becoming a multi-level hoist and drops it after", () => {
    const hoist = changed(objectOf({}), "multiLevelHoist");
    expect(hoist.multiLevel).toEqual({ adjustDistances: [], decelerationRatio: 50 });
    const withPoints = { ...hoist, multiLevel: { adjustDistances: [200], decelerationRatio: 30 } };
    expect(changed(withPoints, "singlePointMove")).not.toHaveProperty("multiLevel");
    expect(changed(withPoints, "staticProp")).not.toHaveProperty("multiLevel");
  });
});

describe("changeObjectControlType hoists", () => {
  const boundSwing = () => {
    const object = objectOf({
      controlType: "multiPointSwing",
      motionParams: {
        h: { ...MOTION_DEFAULTS.move },
        p: { ...MOTION_DEFAULTS.swingX },
        y: { ...MOTION_DEFAULTS.yawY, maxAngle: 720 },
      },
      mountLayout: { kind: "line", spacings: [200, 200, 200] },
      axes: [-300, -100, 100, 300].map((x, i) => ({
        key: String(i + 3), custom: i === 1, mount: { x, z: 0 },
      })),
    });
    const state = stateOf(object);
    state.plcs = [{ id: 10, masterTypeId: "AC810_1", ip: "192.168.0.1", status: "offline" }];
    state.motors = object.axes.map((axis, i) => ({
      id: 20 + i, plcId: 10, productModel: "hoist", busNo: 0, axisType: 0,
      nodeAddress: null, selected: true, controlledObjectId: object.id, axisKey: axis.key, params: {},
    }));
    const document = createEmptyDocument({ id: "swing", name: "swing", author: "" });
    document.setup = persistSetupFromWizard(state);
    return { document, object };
  };

  it.each([
    "dualTiltFourPointSwing", "singlePointMove", "singlePointRotation", "multiLevelHoist", "continuousRotation",
  ] as const)("keeps all hoists and bindings when switching to %s", (type) => {
    const { document, object } = boundSwing();
    const rewrites = type === "continuousRotation";
    const impact = analyzeControlTypeChangeImpact(document, [object.id], type);
    expect(impact).toMatchObject({
      changed: rewrites, removedDriveAxes: 0, unboundMotors: 0, axisTypeChangeMotors: rewrites ? 4 : 0,
    });
    const next = applyControlTypeChange(document, [object.id], type);
    expect(() => assertProjectDocumentStructure(next)).not.toThrow();
    expect(next.setup.controlledObjects[0]!.driveAxes).toEqual(document.setup.controlledObjects[0]!.driveAxes);
    expect(next.setup.controlledObjects[0]!.mountLayout).toEqual(type === "dualTiltFourPointSwing" ? object.mountLayout : undefined);
    expect(next.setup.motors).toEqual(
      document.setup.motors.map((motor) => ({ ...motor, axisType: rewrites ? 1 : 0 })),
    );
    if (type === "dualTiltFourPointSwing") {
      expect(next.setup.controlledObjects[0]!.motionParams?.y).toMatchObject({ minAngle: -20, maxAngle: 20 });
      const { objects, motors } = hydrateSetupFromDocument(next.setup);
      expect(buildModelParamPayload(objects[0]!, motors)?.paramCount).toMatchObject({
        yMinStroke: -20,
        yMaxStroke: 20,
      });
    }
  });

  it("previews and deletes a safety group only when its last device becomes a static prop", () => {
    const { document, object } = boundSwing();
    document.setup.safetyGroup = [{ groupId: 1, name: "舞台", enable: 1, modelList: [object.id] }];
    const rail = applyControlTypeChange(document, [object.id], "railCar");
    expect(rail.setup.safetyGroup).toEqual(document.setup.safetyGroup);
    expect(analyzeControlTypeChangeImpact(rail, [object.id], "staticProp")).toMatchObject({
      changed: true,
      safetyGroups: { updated: [], deleted: ["舞台"] },
    });
    const next = applyControlTypeChange(rail, [object.id], "staticProp");
    expect(next.setup.safetyGroup).toEqual([]);
    expect(() => assertProjectDocumentStructure(next)).not.toThrow();
  });

  it.each(["railCar", "staticProp"] as const)("clears hoists and releases bound motors for %s", (type) => {
    const { document, object } = boundSwing();
    expect(analyzeControlTypeChangeImpact(document, [object.id], type)).toMatchObject({
      changed: true, removedDriveAxes: 4, unboundMotors: 4, axisTypeChangeMotors: 0,
    });
    const next = applyControlTypeChange(document, [object.id], type);
    expect(() => assertProjectDocumentStructure(next)).not.toThrow();
    expect(next.setup.controlledObjects[0]!.driveAxes).toEqual([]);
    expect(next.setup.motors).toEqual(
      document.setup.motors.map((motor) => ({ ...motor, controlledObjectId: null, axisKey: null })),
    );

    const state = stateOf(changed(object, type));
    const stale = applyMultiPointAxesConfiguration(state, object.id, {
      axes: object.axes, safetyRadius: 1200, initialTiltDirection: 0, mountLayout: { kind: "custom" },
      unbindAxisKeys: [], bindAxisMotors: [],
    });
    expect(stale.applied).toBe(false);
    expect(stale.state).toBe(state);
  });

  it.each(["dualTiltFourPointSwing", "singlePointMove"] as const)("keeps nonconsecutive keys when expanding %s to four hoists", (type) => {
    const axes = [
      { key: "4", custom: true, mount: { x: -300, z: 0 } },
      { key: "1", custom: false, mount: { x: 300, z: 0 } },
    ];
    const object = objectOf({ controlType: type, axes });
    const next = changed(object, "multiPointSwing");
    expect(next.axes.slice(0, 2)).toEqual(axes);
    expect(next.axes.map(axis => axis.key)).toEqual(["4", "1", "0", "2"]);
  });
});

describe("continuous rotation hoist configuration", () => {
  it.each([
    { layout: { kind: "custom" }, mounts: [{ x: 75, z: -20 }] },
    { layout: { kind: "line", spacings: [120] }, mounts: [{ x: -60, z: 0 }, { x: 60, z: 0 }] },
    {
      layout: { kind: "circle", radius: 50, chordLengths: [60, 80, 60, 80] },
      mounts: [{ x: -40, z: -30 }, { x: -40, z: 30 }, { x: 40, z: 30 }, { x: 40, z: -30 }],
    },
  ] satisfies { layout: MountLayout; mounts: { x: number; z: number }[] }[])(
    "saves and reopens a $layout.kind layout with its motor binding", ({ layout, mounts }) => {
      const object = changed(objectOf({}), "continuousRotation");
      const state = stateOf(object);
      state.plcs = [{ id: 10, masterTypeId: "AC810_1", ip: "192.168.0.1", status: "offline" }];
      state.motors = [{
        id: 20, plcId: 10, productModel: "hoist", busNo: 0, axisType: 1, nodeAddress: null,
        selected: true, controlledObjectId: null, axisKey: null, params: {},
      }];
      const axes = mounts.map((mount, i) => ({ key: String(i), custom: false, mount }));
      const result = applyMultiPointAxesConfiguration(state, object.id, {
        axes, mountLayout: layout, safetyRadius: 0, initialTiltDirection: 0,
        unbindAxisKeys: [], bindAxisMotors: [{ axisKey: "0", motorId: 20 }],
      });
      expect(result.applied).toBe(true);
      const document = createEmptyDocument({ id: "rotation", name: "rotation", author: "" });
      document.setup = persistSetupFromWizard(result.state);
      assertProjectDocumentStructure(document);
      const reopened = readStoredProjectDocument(JSON.parse(JSON.stringify(document)));
      const restored = hydrateSetupFromDocument(reopened.setup);
      expect(restored.objects[0]).toMatchObject({ controlType: "continuousRotation", axes, mountLayout: layout });
      expect(restored.motors[0]).toMatchObject({ controlledObjectId: object.id, axisKey: "0", axisType: 1 });
    },
  );
});

describe("multi-point swing params", () => {
  const dualTilt = () =>
    changed(objectOf({ shapeDimensions: { width: 3000, height: 1000, depth: 3000 }, dimensions: { w: 3000, h: 1000, d: 3000 } }), "dualTiltFourPointSwing");

  const apply = (object: ControlledObject, mounts: Array<{ x: number; z: number }>) =>
    applyMultiPointAxesConfiguration(stateOf(object), object.id, {
      axes: mounts.map((mount, index) => ({ key: String(index), custom: false, mount })),
      safetyRadius: 1200,
      initialTiltDirection: 30,
      mountLayout: { kind: "custom" },
      unbindAxisKeys: [],
      bindAxisMotors: [],
    });

  it("has no mount rotation and keeps the initial tilt of a dual tilt at 0", () => {
    const object = dualTilt();
    expect(object).not.toHaveProperty("mountRotation");
    expect(object.initialTiltDirection).toBe(0);
    expect(changed({ ...object, initialTiltDirection: 45 }, "dualTiltFourPointSwing").initialTiltDirection).toBe(0);
  });

  it("saves the safety radius of a dual tilt but not its initial tilt", () => {
    const result = apply(dualTilt(), [
      { x: -500, z: 0 },
      { x: 500, z: 0 },
    ]);
    expect(result.applied).toBe(true);
    expect(result.state.objects[0]).toMatchObject({ safetyRadius: 1200, initialTiltDirection: 0 });
    expect(result.state.objects[0]).not.toHaveProperty("mountRotation");
  });

  it("needs two dual tilt hoists on one axis with the origin between them", () => {
    for (const mounts of [
      [{ x: 0, z: -300 }, { x: 0, z: 600 }],
      [{ x: 0, z: 0 }, { x: 800, z: 0 }],
    ]) {
      expect(apply(dualTilt(), mounts).applied).toBe(true);
    }
    for (const mounts of [
      [{ x: -500, z: 100 }, { x: 500, z: 100 }],
      [{ x: 200, z: 0 }, { x: 500, z: 0 }],
      [{ x: -500, z: -500 }, { x: 500, z: 500 }],
      [{ x: 0.01, z: -675 }, { x: 0.01, z: 675 }],
      [{ x: 0, z: 0 }, { x: 0, z: 0 }],
    ]) {
      const result = apply(dualTilt(), mounts);
      expect(result.applied).toBe(false);
      expect(result.reason).toContain("同一 X 或 Y 轴");
    }
  });

  it("accepts the opposite edge midpoints produced by perimeter distribution", () => {
    const mounts = distributeMounts(
      { kind: "rectangle", halfWidth: 1000, halfDepth: 750 }, "rect-perimeter", 2,
    );
    expect(mounts.map(({ z }) => z)).toEqual([-675, 675]);
    expect(apply(dualTilt(), mounts).applied).toBe(true);
  });
});
