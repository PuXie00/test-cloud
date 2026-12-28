import { describe, expect, it } from "vitest";
import { MOTION_DEFAULTS } from "./configuration-rules";
import { isSingleFrame } from "./action-sequence/single-frame-shape";
import type { ActionSequenceConfig, TimelineBlock } from "./action-sequence/types";
import { GZ_2025_DOCUMENT } from "./mock-documents/gz-2025.document";
import { SH_BALLET_DOCUMENT } from "./mock-documents/sh-ballet.document";
import { createEmptyDocument } from "./project-document-empty";
import { assertProjectDocumentStructure, readStoredProjectDocument } from "./project-document-assert";
import { validateProjectDocument } from "./project-document-validate";
import { hydrateSetupFromDocument } from "./setup-hydrate";
import { persistSetupFromWizard } from "./setup-persist";
import {
  getMotionItemRepairIssue,
  getProgramRepairIssues,
  resolveMotionLaunchBlock,
} from "./project-motion-readiness";
import type { ProgramItemRef, ControlledObjectConfig, ProjectDocument } from "./project-document-types";

const OBJECT_A = 1;
const OBJECT_B = 2;

const makeObject = (
  id: number,
  name: string,
  overrides: Partial<ControlledObjectConfig> = {},
): ControlledObjectConfig => ({
  id,
  name,
  controlType: 2,
  enabledVirtualAxes: ["v1"],
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  pulleyDistance: 0,
  modelRunDirection: 1,
  driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
  maxAxisVelocity: 200,
  motionParams: { h: { ...MOTION_DEFAULTS.move } },
  params: {},
  ...overrides,
});

const origin = { v1: 0, v2: 0, v3: 0 };

const emptySequence = (id = 1): ActionSequenceConfig => ({
  id,
  name: "Empty",
  trajectoryMode: false,
  blocks: [],
  segments: [],
});

const validSequence = (id = 2): ActionSequenceConfig => ({
  id,
  name: "Ok",
  trajectoryMode: false,
  blocks: [
    {
      id: "pose-1",
      kind: "pose",
      objectId: OBJECT_A,
      atMs: 1000,
      pose: { v1: 80, v2: 0, v3: 0 },
    },
  ],
  segments: [],
});

const documentOf = (
  extra?: Partial<Pick<ProjectDocument, "setup" | "motion">>,
): ProjectDocument => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [makeObject(OBJECT_A, "A"), makeObject(OBJECT_B, "B")];
  if (extra?.setup) Object.assign(document.setup, extra.setup);
  if (extra?.motion) Object.assign(document.motion, extra.motion);
  return document;
};

describe("setup.safetyGroup", () => {
  const group = { groupId: 1, name: "舞台", enable: 1 as const, modelList: [OBJECT_A, OBJECT_B] };

  it("preserves overlapping groups when changing the setup and reopening old and new documents", () => {
    const document = documentOf();
    expect(readStoredProjectDocument(document).setup.safetyGroup).toBeUndefined();
    document.setup.safetyGroup = [group, { groupId: 3, name: "左侧", enable: 0, modelList: [OBJECT_A] }];
    const wizard = hydrateSetupFromDocument(document.setup);
    wizard.objects[0]!.name = "新名称";
    const setup = persistSetupFromWizard(wizard, document.setup);
    const reopened = readStoredProjectDocument(JSON.parse(JSON.stringify({ ...document, setup })));
    expect(reopened.setup.safetyGroup).toEqual(document.setup.safetyGroup);
    expect(validateProjectDocument(reopened).ok).toBe(true);
  });

  it.each([
    { groupId: 0 }, { groupId: -1 }, { groupId: 1.5 }, { groupId: 1 },
    { name: " " }, { name: " 舞台 " }, { enable: 2 },
    { modelList: [] }, { modelList: [OBJECT_A, OBJECT_A] }, { modelList: [99] },
  ])("rejects an invalid group on load and edit: %j", (invalid) => {
    const document = documentOf();
    document.setup.safetyGroup = [
      group,
      { ...group, groupId: 2, name: "左侧", ...invalid },
    ] as typeof document.setup.safetyGroup;
    expect(() => readStoredProjectDocument(document)).toThrow(/setup\.safetyGroup/);
    expect(validateProjectDocument(document).ok).toBe(false);
  });

  it("does not accept static props as model devices", () => {
    const document = documentOf();
    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "无控制", {
      controlType: 0, enabledVirtualAxes: [], driveAxes: [], motionParams: {},
    });
    document.setup.safetyGroup = [group];
    expect(() => readStoredProjectDocument(document)).toThrow(/modelList/);
    expect(validateProjectDocument(document).ok).toBe(false);
  });

  it("checks the model references inside each snapshot", () => {
    const document = structuredClone(GZ_2025_DOCUMENT);
    document.snapshots[0]!.payload.setup.safetyGroup = [{ ...group, modelList: [65535] }];
    expect(() => readStoredProjectDocument(document)).toThrow(/snapshots\[0\]\.payload\.setup\.safetyGroup/);
  });
});

describe("单帧", () => {
  const reopen = (document: ProjectDocument) => readStoredProjectDocument(JSON.parse(JSON.stringify(document)));

  it("试用时存过单帧标记的工程照样能打开，标记不起作用", () => {
    const document = documentOf();
    const [first, second] = [validSequence(2), validSequence(3)];
    const marked = { ...second, singleFrame: true, blocks: [...second.blocks, { ...second.blocks[0]!, id: "again", atMs: 9000 } as TimelineBlock] };
    document.motion.actionSequences = [first, marked];
    const [single, multi] = reopen(document).motion.actionSequences;
    expect([isSingleFrame(single), isSingleFrame(multi)]).toEqual([true, false]);
  });

  it("位姿上的速度、加减速度必须大于 0", () => {
    const document = documentOf();
    const withRates = (speed: number): ActionSequenceConfig => {
      const sequence = validSequence();
      return { ...sequence, blocks: [{ ...sequence.blocks[0]!, moveRates: { v1: { speed, acceleration: 20 } } } as TimelineBlock] };
    };
    document.motion.actionSequences = [withRates(80)];
    expect(reopen(document).motion.actionSequences[0]!.blocks[0]).toMatchObject({ moveRates: { v1: { speed: 80, acceleration: 20 } } });
    document.motion.actionSequences = [withRates(0)];
    expect(() => reopen(document)).toThrow(/moveRates/);
  });
});

describe("validateProjectDocument sequence refs", () => {
  it("does not type motion with positionCues", () => {
    const document = createEmptyDocument({ id: "t", name: "t", author: "a" });
    expect(document.motion).not.toHaveProperty("positionCues");
  });

  it("accepts empty authored sequences as structurally ok", () => {
    const document = documentOf({
      motion: {
        actionSequences: [emptySequence()],
        programs: [],
      },
    });
    expect(validateProjectDocument(document).ok).toBe(true);
  });

  it("does not throw when a sequence preset cannot be resolved", () => {
    const document = documentOf({
      motion: {
        actionSequences: [
          {
            id: 3,
            name: "Bad",
            trajectoryMode: false,
            blocks: [
              {
                id: "p1",
                kind: "static-preset",
                presetId: "not-a-preset",
                atMs: 1000,
                orderedObjectIds: [OBJECT_A, OBJECT_B],
                params: { v1: 0, v2: 0, v3: 0 },
              },
            ],
            segments: [],
          },
        ],
        programs: [],
      },
    });
    expect(() => validateProjectDocument(document)).not.toThrow();
    expect(validateProjectDocument(document).ok).toBe(true);
  });

  it("reports unknown objects in pose blocks, commands, and presets", () => {
    const document = documentOf({
      motion: {
        actionSequences: [
          {
            id: 4,
            name: "Refs",
            trajectoryMode: false,
            blocks: [
              { id: "pose", kind: "pose", objectId: 98, atMs: 1000, pose: origin },
              { id: "cmd", kind: "instruction",
      presetId: "set-enabled", objectId: 97, atMs: 0, instr: { enabled: true } },
              {
                id: "preset",
                kind: "static-preset",
                presetId: "static-flat",
                atMs: 500,
                orderedObjectIds: [OBJECT_A, 96],
                params: { v1: 0, v2: 0, v3: 0 },
              },
            ],
            segments: [],
          },
        ],
        programs: [],
      },
    });
    const result = validateProjectDocument(document);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.includes("98"))).toBe(true);
    expect(result.errors.some((error) => error.includes("97"))).toBe(true);
    expect(result.errors.some((error) => error.includes("96"))).toBe(true);
  });

  it("rejects non-sequence program items and dangling sequence refs", () => {
    const document = documentOf({
      motion: {
        actionSequences: [emptySequence(1)],
        programs: [
          {
            id: "p-bad",
            name: "Bad",
            chapters: [
              {
                id: "ch",
                name: "Ch",
                items: [
                  { kind: "cue", refId: "missing-cue-ref" },
                  { kind: "sequence", refId: 17, channelIndex: 0, entryId: "ref-17" },
                ] as unknown as ProgramItemRef[],
              },
            ],
          },
        ],
      },
    });
    const result = validateProjectDocument(document);
    expect(result.ok).toBe(false);
    expect(result.errors.some((error) => error.includes("must be sequence"))).toBe(true);
    expect(result.errors.some((error) => error.includes("17"))).toBe(true);
    expect(result.errors.some((error) => error.includes("missing-cue-ref"))).toBe(false);
  });

});

describe("pose blocks with axes left unset", () => {
  it("accepts a missing axis but still rejects a non-number one", () => {
    const sequence: ActionSequenceConfig = {
      ...validSequence(),
      blocks: [{ id: "pose-1", kind: "pose", objectId: OBJECT_A, atMs: 1000, pose: { v1: 80 } }],
    };
    const document = documentOf();
    document.motion.actionSequences = [sequence];
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();

    sequence.blocks[0] = {
      id: "pose-1",
      kind: "pose",
      objectId: OBJECT_A,
      atMs: 1000,
      pose: { v1: 80, v2: "x" as never },
    };
    expect(() => assertProjectDocumentStructure(document)).toThrow(/pose\.v2/);
  });

  it("accepts pass speeds and rejects bad ones", () => {
    const sequence: ActionSequenceConfig = {
      ...validSequence(),
      blocks: [
        { id: "pose-1", kind: "pose", objectId: OBJECT_A, atMs: 1000, pose: { v1: 80 }, passSpeeds: { v1: 120 } },
      ],
    };
    const document = documentOf();
    document.motion.actionSequences = [sequence];
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();

    const valid = sequence.blocks[0]!;
    sequence.blocks[0] = { ...valid, passSpeeds: { v1: -1 } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/passSpeeds/);
    sequence.blocks[0] = { ...valid, passSpeeds: { v4: 1 } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/passSpeeds/);
  });

  it("accepts a reference to another sequence and checks what it stores", () => {
    const stored: TimelineBlock = { id: "inner", kind: "pose", objectId: OBJECT_A, atMs: 0, pose: { v1: 80 } };
    const ref: TimelineBlock = {
      id: "ref-1",
      kind: "sequence-ref",
      sequenceId: 2,
      atMs: 1000,
      durationMs: 0,
      orderedObjectIds: [OBJECT_A],
      content: { name: "抬起", trajectoryMode: false, blocks: [stored], segments: [] },
    };
    const sequence: ActionSequenceConfig = { ...validSequence(), blocks: [ref] };
    const document = documentOf();
    document.motion.actionSequences = [sequence];
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();

    ref.content.transitionDefaultsByObject = { [OBJECT_A]: { speed: 20, acceleration: 10 } };
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();
    ref.content.transitionDefaultsByObject[OBJECT_A]!.speed = 0;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/content\.transitionDefaultsByObject/);
    delete ref.content.transitionDefaultsByObject;
    sequence.blocks[0] = { ...ref, content: { ...ref.content, blocks: [{ ...stored, atMs: -1 }] } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/content\.blocks/);
    sequence.blocks[0] = { ...ref, content: { ...ref.content, name: 3 } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/content\.name/);
  });

  it("accepts pass speeds that follow a segment and rejects unknown rules", () => {
    const pose = { id: "pose-1", kind: "pose", objectId: OBJECT_A, atMs: 1000, pose: { v1: 80 } } as const;
    const sequence: ActionSequenceConfig = {
      ...validSequence(),
      blocks: [{ ...pose, passSpeedModes: { v1: "prev" } }],
    };
    const document = documentOf();
    document.motion.actionSequences = [sequence];
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();

    sequence.blocks[0] = { ...pose, passSpeedModes: { v1: "fast" } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/passSpeedModes/);
    sequence.blocks[0] = { ...pose, passSpeedModes: { v4: "next" } } as never;
    expect(() => assertProjectDocumentStructure(document)).toThrow(/passSpeedModes/);
  });
});

describe("zero-hoist control types", () => {
  it.each([0, 5] as const)("rejects a hoist layout for control type %i", (controlType) => {
    const document = documentOf();
    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", {
      controlType, enabledVirtualAxes: [], motionParams: {}, driveAxes: [], mountLayout: { kind: "custom" },
    });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/mountLayout/);
  });

  it.each([0, 5] as const)("clears legacy points and bindings on load for control type %i", (controlType) => {
    const document = structuredClone(GZ_2025_DOCUMENT);
    for (const setup of [document.setup, document.snapshots[0]!.payload.setup]) {
      const object = setup.controlledObjects[0]!;
      object.controlType = controlType;
      object.enabledVirtualAxes = [];
      object.motionParams = {};
      expect(object.driveAxes.length).toBeGreaterThan(0);
      expect(setup.motors.some(motor => motor.controlledObjectId === object.id)).toBe(true);
    }
    expect(() => assertProjectDocumentStructure(document)).toThrow(/expected at most 0 drive axes/);
    const persisted = persistSetupFromWizard(hydrateSetupFromDocument(document.setup));
    const normalized = readStoredProjectDocument(document);
    expect(persisted.controlledObjects[0]!.driveAxes).toEqual([]);
    expect(persisted.motors.map(({ controlledObjectId, axisKey }) => [controlledObjectId, axisKey])).toEqual(
      normalized.setup.motors.map(({ controlledObjectId, axisKey }) => [controlledObjectId, axisKey]),
    );
    for (const setup of [normalized.setup, normalized.snapshots[0]!.payload.setup]) {
      const object = setup.controlledObjects[0]!;
      expect(object.driveAxes).toEqual([]);
      for (const motor of GZ_2025_DOCUMENT.setup.motors) {
        expect(setup.motors.find(item => item.id === motor.id)).toEqual(
          motor.controlledObjectId === object.id ? { ...motor, controlledObjectId: null, axisKey: null } : motor,
        );
      }
    }
    expect(() => assertProjectDocumentStructure(normalized)).not.toThrow();
  });
});

describe("object mount parentId", () => {
  it("accepts a numeric parent and rejects a string one structurally", () => {
    const document = documentOf();
    document.setup.controlledObjects[1] = makeObject(OBJECT_B, "B", { parentId: OBJECT_A });
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();
    expect(validateProjectDocument(document).ok).toBe(true);

    document.setup.controlledObjects[1] = makeObject(OBJECT_B, "B", {
      parentId: String(OBJECT_A) as never,
    });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/parentId/);
  });

  it("reports unknown parents, self mounts and cycles", () => {
    const unknown = documentOf();
    unknown.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", { parentId: 99 });
    expect(validateProjectDocument(unknown).errors).toEqual([`object ${OBJECT_A}: unknown parentId 99`]);

    const self = documentOf();
    self.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", { parentId: OBJECT_A });
    expect(validateProjectDocument(self).errors).toEqual([`object ${OBJECT_A}: mounted on itself`]);

    const cycle = documentOf();
    cycle.setup.controlledObjects = [
      makeObject(OBJECT_A, "A", { parentId: OBJECT_B }),
      makeObject(OBJECT_B, "B", { parentId: OBJECT_A }),
    ];
    expect(validateProjectDocument(cycle).errors).toHaveLength(2);
  });
});

describe("object tintModel", () => {
  it("accepts a boolean or nothing and rejects other values structurally", () => {
    const document = documentOf();
    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", { tintModel: true });
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();
    expect(validateProjectDocument(document).ok).toBe(true);

    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", { tintModel: "yes" as never });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/tintModel/);
  });
});

describe("project-motion-readiness sequence gate", () => {
  it("blocks a missing sequence or a sequence with error issues", () => {
    const document = documentOf({
      motion: {
        actionSequences: [
          {
            id: 98,
            name: "Invalid",
            trajectoryMode: false,
            blocks: [
              { id: "pose", kind: "pose", objectId: OBJECT_A, atMs: -1, pose: { v1: 80, v2: 0, v3: 0 } },
            ],
            segments: [],
          },
        ],
        programs: [
          {
            id: "prog",
            name: "Prog",
            chapters: [
              {
                id: "ch",
                name: "Ch",
                items: [
                  { kind: "sequence", refId: 98, channelIndex: 0, entryId: "ref-98" },
                  { kind: "sequence", refId: 96, channelIndex: 0, entryId: "ref-96" },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(getMotionItemRepairIssue(document, "sequence", 96)?.code).toBe(
      "empty-sequence",
    );
    expect(getMotionItemRepairIssue(document, "sequence", 98)?.code).toBe(
      "empty-sequence",
    );
    expect(resolveMotionLaunchBlock(document, "sequence", 98)).not.toBeNull();
    expect(
      getProgramRepairIssues(document, "prog")
        .map((issue) => issue.itemId)
        .sort((left, right) => Number(left) - Number(right)),
    ).toEqual([96, 98]);
  });

  it("allows a sequence that exists and has no error-severity issues", () => {
    const document = documentOf({
      motion: {
        actionSequences: [validSequence()],
        programs: [],
      },
    });
    expect(getMotionItemRepairIssue(document, "sequence", 2)).toBeNull();
    expect(resolveMotionLaunchBlock(document, "sequence", 2)).toBeNull();
  });
});

describe("virtual axis max velocity fields", () => {
  it("rejects motion axis p without defaultMaxVelocity", () => {
    const document = documentOf({
      setup: {
        plcs: [],
        motors: [],
        controlledObjects: [
          makeObject(OBJECT_A, "A", {
            controlType: 9,
            enabledVirtualAxes: ["v1", "v2", "v3"],
            safetyRadius: 1850,
            initialTiltDirection: 0,
            motionParams: {
              h: { ...MOTION_DEFAULTS.move },
              p: { ...MOTION_DEFAULTS.swingX, defaultMaxVelocity: undefined },
              y: { ...MOTION_DEFAULTS.swingY },
            },
            driveAxes: [
              { key: "0", mount: { x: 0, z: 0 } },
              { key: "1", mount: { x: 1, z: 0 } },
              { key: "2", mount: { x: 1, z: 1 } },
              { key: "3", mount: { x: 0, z: 1 } },
            ],
          }),
        ],
        alignment: {},
      },
    });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/motionParams\.p\.defaultMaxVelocity/);
  });

  it("rejects motionParams keyed by motion kind instead of h / p / y", () => {
    const document = documentOf();
    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", {
      motionParams: { move: { ...MOTION_DEFAULTS.move } } as never,
    });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/motion axis "h"/);
  });

  it("rejects defaultMaxVelocity on motion axis h", () => {
    const document = documentOf();
    document.setup.controlledObjects[0] = makeObject(OBJECT_A, "A", {
      motionParams: { h: { ...MOTION_DEFAULTS.move, defaultMaxVelocity: 3 } },
    });
    expect(() => assertProjectDocumentStructure(document)).toThrow(/motionParams\.h\.defaultMaxVelocity/);
  });

  it("accepts swing objects with defaultMaxVelocity on p / y", () => {
    const document = documentOf({
      setup: {
        plcs: [],
        motors: [],
        controlledObjects: [
          makeObject(OBJECT_A, "A", {
            controlType: 7,
            enabledVirtualAxes: ["v1", "v2", "v3"],
            safetyRadius: 1000,
            initialTiltDirection: 0,
            motionParams: {
              h: { ...MOTION_DEFAULTS.move },
              p: { ...MOTION_DEFAULTS.swingX },
              y: { ...MOTION_DEFAULTS.yawY },
            },
            driveAxes: [
              { key: "0", mount: { x: 0, z: 0 } },
              { key: "1", mount: { x: 1, z: 0 } },
              { key: "2", mount: { x: 0, z: 1 } },
              { key: "3", mount: { x: 1, z: 1 } },
            ],
          }),
        ],
        alignment: {},
      },
    });
    expect(() => assertProjectDocumentStructure(document)).not.toThrow();
  });

  it("mock documents satisfy virtual-axis max fields", () => {
    expect(() => assertProjectDocumentStructure(GZ_2025_DOCUMENT)).not.toThrow();
    expect(() => assertProjectDocumentStructure(SH_BALLET_DOCUMENT)).not.toThrow();
  });

});
