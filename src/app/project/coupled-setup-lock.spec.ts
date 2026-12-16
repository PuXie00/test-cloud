import { describe, expect, it } from "vitest";
import { changesCoupledSetup, isCoupledMotor } from "./coupled-setup-lock";
import { GZ_2025_DOCUMENT } from "./mock-documents/gz-2025.document";
import { applyObjectDeletion } from "./project-object-deletion";
import type { ProjectSetup } from "./project-document-types";

const setup = GZ_2025_DOCUMENT.setup;
const ids = new Set([7]);
const changed = (edit: (next: ProjectSetup) => void) => {
  const next = structuredClone(setup);
  edit(next);
  return changesCoupledSetup(setup, next, ids);
};

describe("coupled setup records", () => {
  it("locks the model, alignment, its drive axes and all bound motor changes", () => {
    expect(isCoupledMotor(setup.motors[0]!, ids)).toBe(true);
    expect(isCoupledMotor(setup.motors[1]!, ids)).toBe(false);
    expect(isCoupledMotor({ controlledObjectId: null }, ids)).toBe(false);
    expect(changed((next) => { next.controlledObjects[0]!.motionParams.h!.speed++; })).toBe(true);
    expect(changed((next) => { next.controlledObjects[0]!.driveAxes[0]!.mount!.x++; })).toBe(true);
    expect(changed((next) => { delete next.alignment["7"]; })).toBe(true);
    expect(changed((next) => { next.motors[0]!.params.maxAxisVelocity = 30; })).toBe(true);
    expect(changed((next) => { next.motors[0]!.axisKey = "1"; })).toBe(true);
    expect(changed((next) => { next.motors[0]!.controlledObjectId = null; })).toBe(true);
    expect(changed((next) => { next.motors[0]!.controlledObjectId = 8; })).toBe(true);
    expect(changed((next) => { next.motors[1]!.controlledObjectId = 7; })).toBe(true);
    expect(changed((next) => { next.motors.shift(); })).toBe(true);
    expect(changesCoupledSetup(setup, applyObjectDeletion(GZ_2025_DOCUMENT, [7]).setup, ids)).toBe(true);
  });

  it("allows edits to other devices on the same PLC and non-device setup changes", () => {
    expect(changed((next) => {
      next.motors[1]!.params.maxAxisVelocity = 35;
      next.controlledObjects[1]!.name = "其他物体";
      next.motors.reverse();
      next.controlledObjects.reverse();
      delete next.alignment["8"];
      next.manualJog = {};
      next.safetyGroup = [{ groupId: 1, name: "组一", enable: 1, modelList: [7] }];
    })).toBe(false);
    expect(changesCoupledSetup(setup, applyObjectDeletion(GZ_2025_DOCUMENT, [8]).setup, ids)).toBe(false);
  });
});
