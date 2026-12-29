import { createDefaultAxisProfiles } from "@/app/project/action-sequence/motion-profile";
import { layoutParticipants } from "@/app/project/action-sequence/preset-layout";
import { dynamicPresetProfileDurationMs } from "@/app/project/action-sequence/preset-registry";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import type { ActionSequenceConfig, KeyframePose, TimelineBlock } from "@/app/project/action-sequence/types";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { normalizeMotionAxisParams } from "@/app/project/motion-acceleration";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import type { ControlledObjectConfig, MotorConfig, ProjectDocument } from "@/app/project/project-document-types";

/** 排练用的一台戏：4 块屏、24 个球（4 排 6 列）、4 个飘摆架、2 个转台，花开、造型、预设、引用各一条动作 */
const MAX_VELOCITY = 1200;
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

export const LEDS = range(101, 4);
export const BALLS = range(121, 24);
export const SWINGS = range(151, 4);
export const TURNS = range(161, 2);
/** 球第几排（0 是前排）、第几列（0 在屏幕最右） */
export const rowOf = (id: number) => Math.floor((id - BALLS[0]!) / 6);
export const columnOf = (id: number) => (id - BALLS[0]!) % 6;
export const BACK_ROW = BALLS.filter((id) => rowOf(id) === 3);

const lift = () =>
  normalizeMotionAxisParams(
    { ...MOTION_DEFAULTS.move, minAngle: 0, maxAngle: 6000, speed: 300, accelTime: 1.5, minAccelTime: 0.8 },
    MAX_VELOCITY,
  );
const swing = () => normalizeMotionAxisParams({ ...MOTION_DEFAULTS.swingX, speed: 4, defaultMaxVelocity: 12 }, 12);
const rotation = () =>
  normalizeMotionAxisParams({ ...MOTION_DEFAULTS.rotation, minAngle: 0, maxAngle: 360, speed: 20 }, 90);

const motors: MotorConfig[] = [];
const bind = (objectId: number, keys: readonly string[], maxAxisVelocity = MAX_VELOCITY) => {
  for (const axisKey of keys) {
    motors.push({
      id: 1001 + motors.length, productModel: "YZ_AXIS_HOIST_500KG", plcId: 1, busNo: motors.length < 40 ? 0 : 1,
      axisType: maxAxisVelocity === MAX_VELOCITY ? 0 : 1, nodeAddress: `1.${motors.length + 1}`,
      controlledObjectId: objectId, axisKey,
      params: { workingStroke: 253, maxAxisVelocity, reductionRatio: 15, axisDirection: 1, positionError: 100 },
    });
  }
};
const common = {
  centerOffset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, pulleyDistance: 0, modelRunDirection: 1 as const,
  maxAxisVelocity: MAX_VELOCITY, params: {}, driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
};

const controlledObjects: ControlledObjectConfig[] = [
  ...LEDS.map((id, i): ControlledObjectConfig => ({
    ...common, id, name: `LED屏-0${i + 1}`, controlType: 2, enabledVirtualAxes: ["v1"], shapePreset: "cube",
    shapeDimensions: { width: 1700, height: 1100, depth: 120 }, dimensions: { w: 1700, h: 1100, d: 120 },
    position: { x: -2850 + i * 1900, y: 7600, z: -4200 }, color: "#2286ee", motionParams: { h: lift() },
  })),
  ...BALLS.map((id, i): ControlledObjectConfig => ({
    ...common, id, name: `球-${String(i + 1).padStart(2, "0")}`, controlType: 2, enabledVirtualAxes: ["v1"], shapePreset: "sphere",
    shapeDimensions: { diameter: 520 }, dimensions: { w: 520, h: 520, d: 520 },
    position: { x: -4000 + columnOf(id) * 1600, y: 7600, z: 2300 - rowOf(id) * 1500 }, color: "#f360b4", motionParams: { h: lift() },
  })),
  ...SWINGS.map((id, i): ControlledObjectConfig => ({
    ...common, id, name: `飘摆架-0${i + 1}`, controlType: 9, enabledVirtualAxes: ["v1", "v2", "v3"], shapePreset: "ring",
    shapeDimensions: { outerDiameter: 1700, innerDiameter: 1100, thickness: 160 }, dimensions: { w: 1700, h: 160, d: 1700 },
    position: { x: i % 2 === 0 ? -6300 : 6300, y: 7600, z: i < 2 ? 1800 : -1600 }, color: "#8e5cbc",
    safetyRadius: 1850, initialTiltDirection: 0,
    driveAxes: [[-600, -600], [600, -600], [600, 600], [-600, 600]].map(([x, z], key) => ({ key: String(key), mount: { x: x!, z: z! } })),
    motionParams: { h: lift(), p: swing(), y: swing() },
  })),
  ...TURNS.map((id, i): ControlledObjectConfig => ({
    ...common, id, name: `转台-0${i + 1}`, controlType: 4, enabledVirtualAxes: ["v1"], shapePreset: "cyl",
    shapeDimensions: { diameter: 2600, height: 160 }, dimensions: { w: 2600, h: 160, d: 2600 },
    position: { x: i === 0 ? -2400 : 2400, y: 80, z: 200 }, color: "#008a7e", maxAxisVelocity: 90, motionParams: { h: rotation() },
  })),
];
for (const id of [...LEDS, ...BALLS]) bind(id, ["0"]);
for (const id of SWINGS) bind(id, ["0", "1", "2", "3"]);
for (const id of TURNS) bind(id, ["0"], 90);

const pose = (tag: string, objectId: number, atMs: number, value: KeyframePose): TimelineBlock => ({
  id: `${tag}-${objectId}`, kind: "pose", objectId, atMs, pose: value,
});

/** 花开时球的放绳长度：后排高、中间高 */
export const bloomLength = (id: number) =>
  4700 - rowOf(id) * 450 - Math.round(Math.cos(((columnOf(id) - 2.5) / 3) * 1.2) * 1300);

const bloom: ActionSequenceConfig = {
  id: 2, name: "花开", trajectoryMode: false, segments: [],
  blocks: [
    ...LEDS.flatMap((id) => [pose("s0", id, 0, { v1: 600 }), pose("s10", id, 10000, { v1: 3800 }), pose("s26", id, 26000, { v1: 4000 }), pose("s36", id, 36000, { v1: 600 })]),
    ...BALLS.flatMap((id) => {
      const lagMs = rowOf(id) * 500;
      return [
        pose("s0", id, 0, { v1: 1000 }), pose("s8", id, 8000 + lagMs, { v1: 5200 - rowOf(id) * 350 }),
        pose("s16", id, 16000 + lagMs, { v1: bloomLength(id) }), pose("s26", id, 26000 + lagMs, { v1: 3900 - rowOf(id) * 300 }),
        pose("s36", id, 36000, { v1: 1000 }),
      ];
    }),
    ...SWINGS.flatMap((id, i) => {
      const side = i % 2 === 0 ? 1 : -1;
      return [
        pose("s0", id, 0, { v1: 900, v2: 0, v3: 0 }), pose("s16", id, 16000, { v1: 3000, v2: 10 * side, v3: 0 }),
        pose("s26", id, 26000, { v1: 3000, v2: -10 * side, v3: 0 }), pose("s36", id, 36000, { v1: 900, v2: 0, v3: 0 }),
      ];
    }),
    ...TURNS.flatMap((id) => [pose("s0", id, 0, { v1: 0 }), pose("s16", id, 16000, { v1: 150 }), pose("s36", id, 36000, { v1: 330 })]),
  ],
  markers: [{ id: "m16", atMs: 16000, name: "花开" }, { id: "m26", atMs: 26000, name: "转身" }, { id: "m36", atMs: 36000, name: "收拢" }],
};

/** 单帧：一起走到的造型 */
const opening: ActionSequenceConfig = {
  id: 5, name: "开场造型", trajectoryMode: false, segments: [],
  blocks: [
    ...LEDS.map((id) => pose("o", id, 0, { v1: 2200 })), ...BALLS.map((id) => pose("o", id, 0, { v1: 3200 - rowOf(id) * 300 })),
    ...SWINGS.map((id) => pose("o", id, 0, { v1: 2400, v2: 6, v3: 0 })),
  ],
};
/** 单帧：球一排排出发 */
const entrance: ActionSequenceConfig = {
  id: 6, name: "依次出场", trajectoryMode: false, segments: [],
  blocks: [...LEDS.map((id) => pose("e", id, 0, { v1: 2600 })), ...BALLS.map((id) => pose("e", id, 4000 + rowOf(id) * 2000, { v1: 3400 }))],
};

const layoutOf = (ids: readonly number[]) =>
  layoutParticipants(ids.map((id) => {
    const { x, z } = controlledObjects.find((object) => object.id === id)!.position;
    return { id, x, z };
  }));
const wave = {
  id: "wave", kind: "dynamic-preset" as const, presetId: "dynamic-wave", startMs: 13000, endMs: 29000, ...layoutOf(BALLS),
  params: { baseV1: 3600, amplitude: -900, staggerMs: 300, cycles: 2, direction: 1 },
};
const surge: ActionSequenceConfig = {
  id: 7, name: "浪起", trajectoryMode: false, segments: [],
  blocks: [
    ...BALLS.flatMap((id) => [pose("p0", id, 0, { v1: 1000 }), pose("p34", id, 34000, { v1: 1000 })]),
    { id: "arc", kind: "static-preset", presetId: "static-arc", atMs: 8000, ...layoutOf(BALLS), params: { baseV1: 4200, amplitude: -1500 } },
    { ...wave, profiles: createDefaultAxisProfiles(dynamicPresetProfileDurationMs(wave)) },
    ...SWINGS.flatMap((id) => [pose("p0", id, 0, { v1: 900, v2: 0, v3: 0 }), pose("p8", id, 8000, { v1: 2600, v2: 8, v3: 0 }), pose("p34", id, 34000, { v1: 900, v2: 0, v3: 0 })]),
  ],
};
const medley: ActionSequenceConfig = {
  id: 8, name: "串烧", trajectoryMode: false, segments: [],
  blocks: [
    ...LEDS.flatMap((id) => [pose("k0", id, 0, { v1: 600 }), pose("k9", id, 9000, { v1: 600 })]),
    buildSequenceRefBlock(bloom, { id: "ref", atMs: 20000 }),
  ],
};

export const rehearsalDocument = (): ProjectDocument => {
  const empty = createEmptyDocument({ id: "rehearsal", name: "排练", author: "demo" });
  return structuredClone({
    ...empty,
    setup: {
      ...empty.setup,
      plcs: [{ id: 1, masterTypeId: "AC810_1", ip: "192.168.1.100" }],
      motors,
      controlledObjects,
      scene: {
        groups: [
          { id: "g-led", name: "LED屏", objectIds: LEDS }, { id: "g-ball", name: "球阵", objectIds: BALLS },
          { id: "g-back", name: "球阵后排", objectIds: BACK_ROW }, { id: "g-swing", name: "飘摆架", objectIds: SWINGS },
        ],
      },
    },
    motion: { ...empty.motion, actionSequences: [bloom, opening, entrance, surge, medley] },
  });
};
