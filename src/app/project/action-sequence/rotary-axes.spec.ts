import { describe, expect, it } from "vitest";
import { planAiTemplateMutation } from "@/app/ai-bridge/ai-action-templates";
import { MOTION_DEFAULTS } from "../configuration-rules";
import { assertActionSequenceStructure } from "../project-document-assert";
import { createEmptyDocument } from "../project-document-empty";
import { sequenceValidationContextFromSetup } from "../project-motion-readiness";
import type { RotaryApproach } from "../rotary-travel";
import { compilePlcAction } from "./compile-plc-action";
import { evaluateResolvedSequence } from "./evaluate-sequence";
import { multiPointFixture, singlePointFixture } from "./nearest-start.fixture";
import { evaluateStartGate } from "./initial-pose-gate";
import { reconcileSegmentConfigs, resolveActionSequence } from "./resolve-sequence";
import { documentWithRotaryApproaches, rotaryAxesOfSetup, withRotaryApproaches } from "./rotary-approach";
import { uncertainRotaryMotion } from "./rotary-dispatch";
import { sequencePathIsClosed } from "./sequence-loop";
import { buildSequenceRefBlock } from "./sequence-ref";
import { sequenceShape } from "./sequence-shape";
import type { ActionSequenceConfig, PoseBlock, TimelineBlock } from "./types";
import { validateActionSequence } from "./validate-sequence";

const TABLE = 5;
const SWING = 4;
const LIFT = 1;
const swing = multiPointFixture();
const objects = [
  singlePointFixture(),
  { ...swing, motionParams: { ...swing.motionParams, y: { ...MOTION_DEFAULTS.yawY } } },
  {
    ...singlePointFixture(), id: TABLE, name: "转台", controlType: 4 as const,
    motionParams: { h: { ...MOTION_DEFAULTS.rotation, speed: 30 } },
  },
];
const axes = rotaryAxesOfSetup({ controlledObjects: objects });
const validation = sequenceValidationContextFromSetup({ setup: { controlledObjects: objects, motors: [] } } as never);

const turn = (id: string, atMs: number, v1: number, approach?: RotaryApproach, objectId = TABLE): PoseBlock =>
  ({ id, kind: "pose", objectId, atMs, pose: { v1 }, ...(approach ? { approach: { v1: approach } } : {}) });
const sequenceOf = (blocks: TimelineBlock[], trajectoryMode = false, id = 1): ActionSequenceConfig => {
  const authored = withRotaryApproaches({ id, name: `动作${id}`, trajectoryMode, blocks, segments: [] }, axes);
  return { ...authored, segments: reconcileSegmentConfigs(resolveActionSequence(authored).segments, []) };
};
const angles = (sequence: ActionSequenceConfig, objectId = TABLE, axis: "v1" | "v3" = "v1") =>
  resolveActionSequence(sequence).posesByObject.get(objectId)!.map((point) => point.pose[axis]);

describe("位姿补上转法", () => {
  it("只给转动轴补，角度收进 0–360°；已经补好的原样返回", () => {
    const sequence = sequenceOf([turn("a", 0, 370), turn("lift", 0, 4000, undefined, LIFT)]);
    expect(sequence.blocks).toEqual([
      { ...turn("a", 0, 10), approach: { v1: { direction: 0 } } },
      turn("lift", 0, 4000, undefined, LIFT),
    ]);
    expect(withRotaryApproaches(sequence, axes)).toBe(sequence);
    expect(() => assertActionSequenceStructure(sequence)).not.toThrow();
  });

  it("模型不再是转动的，去掉这一项；引用里的内容一样处理", () => {
    const child = sequenceOf([turn("a", 0, 0), turn("b", 1000, 90, { direction: 1, turns: 2 })], false, 2);
    const parent = sequenceOf([buildSequenceRefBlock(child, { id: "r", atMs: 0 })]);
    const plain = withRotaryApproaches(parent, new Map());
    const [ref] = plain.blocks;
    expect(ref!.kind === "sequence-ref" && ref.content.blocks.some((block) => "approach" in block)).toBe(false);
    expect(withRotaryApproaches(plain, axes).blocks[0]).toMatchObject({
      content: { blocks: [{ approach: { v1: { direction: 0 } } }, { approach: { v1: { direction: 0 } } }] },
    });
  });

  it("方向、圈数写错时报结构错误", () => {
    const wrong = (approach: unknown) => () =>
      assertActionSequenceStructure({ ...sequenceOf([]), blocks: [{ ...turn("a", 0, 0), approach }] });
    expect(wrong({ v1: { direction: 2 } })).toThrow();
    expect(wrong({ v1: { direction: 1, turns: 1.5 } })).toThrow();
    expect(wrong({ v1: { direction: 1, turns: -1 } })).toThrow();
    expect(wrong({ v2: { direction: 1 } })).toThrow();
  });
});

describe("工程里的动作", () => {
  const documentOf = (actionSequences: ActionSequenceConfig[]) => {
    const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
    return { ...document, setup: { ...document.setup, controlledObjects: objects }, motion: { ...document.motion, actionSequences } };
  };

  it("补一次就稳定，没有要改的返回同一个工程", () => {
    const raw: ActionSequenceConfig = {
      id: 1, name: "转", trajectoryMode: false, segments: [], blocks: [turn("a", 0, 0), turn("b", 9000, 450)],
    };
    const next = documentWithRotaryApproaches(documentOf([raw]));
    expect(next.motion.actionSequences[0]!.blocks[1]).toMatchObject({ pose: { v1: 90 }, approach: { v1: { direction: 0 } } });
    expect(documentWithRotaryApproaches(next)).toBe(next);
  });

  it("AI 写入的也补上，写了圈数的能循环", () => {
    const template = {
      name: "转两圈", trajectoryMode: false, loop: true, segments: [],
      blocks: [turn("a", 0, 0), turn("b", 60_000, 0, { direction: 1, turns: 2 })],
    };
    const { result, document } = planAiTemplateMutation(documentOf([]), { kind: "create-templates", templates: [template] } as never);
    expect(result.ok).toBe(true);
    expect(angles(document!.motion.actionSequences[0]!)).toEqual([0, 720]);
    expect(document!.motion.actionSequences[0]!.blocks[0]).toMatchObject({ approach: { v1: { direction: 0 } } });
  });
});

describe("展开成累计角度", () => {
  it("默认走短弧，写了方向和圈数按它转，前面的位姿改了后面的目标不变", () => {
    expect(angles(sequenceOf([turn("a", 0, 350), turn("b", 1000, 10)]))).toEqual([350, 370]);
    expect(angles(sequenceOf([turn("a", 0, 0), turn("b", 30_000, 90, { direction: 1, turns: 2 })]))).toEqual([0, 810]);
    expect(angles(sequenceOf([turn("a", 0, 30), turn("b", 30_000, 90, { direction: 1, turns: 2 })]))).toEqual([30, 810]);
  });

  it("往回转出负数时整条抬到 0 以上，朝向不变", () => {
    const sequence = sequenceOf([turn("a", 0, 30), turn("b", 60_000, 90, { direction: -1, turns: 2 }), turn("c", 70_000, 100)]);
    expect(angles(sequence)).toEqual([1110, 90, 100]);
    expect(angles(sequenceOf([turn("a", 0, 10), turn("b", 1000, 350)]))).toEqual([370, 350]);
  });

  it("偏转一样展开，同一台的升降不受影响", () => {
    const pose = (id: string, atMs: number, v1: number, v3: number): PoseBlock =>
      ({ id, kind: "pose", objectId: SWING, atMs, pose: { v1, v2: 0, v3 } });
    const sequence = sequenceOf([pose("a", 0, 1000, 350), pose("b", 20_000, 1500, 10)]);
    expect(angles(sequence, SWING, "v3")).toEqual([350, 370]);
    expect(angles(sequence, SWING)).toEqual([1000, 1500]);
  });

  it("某一刻的位姿和首尾造型是 0–360°", () => {
    const resolved = resolveActionSequence(sequenceOf([turn("a", 0, 0), turn("b", 54_000, 90, { direction: 1, turns: 2 })]));
    expect(evaluateResolvedSequence(resolved, 27_000).get(TABLE)!.v1).toBeCloseTo(45);
    expect(sequenceShape(resolved, "end").get(TABLE)).toEqual({ v1: 90 });
  });

  it("引用接在后面时，进入第一帧走短弧，里面仍按自己的圈数转", () => {
    const child = sequenceOf([
      turn("a", 0, 10, { direction: -1, turns: 3 }), turn("b", 30_000, 10, { direction: 1, turns: 1 }),
    ], false, 2);
    const parent = sequenceOf([turn("start", 0, 350), buildSequenceRefBlock(child, { id: "r", atMs: 5000 })]);
    expect(angles(parent)).toEqual([350, 370, 730]);
  });

  it("转过整圈、朝向相同就能循环", () => {
    const closed = (blocks: TimelineBlock[]) => sequencePathIsClosed(resolveActionSequence(sequenceOf(blocks)));
    expect(closed([turn("a", 0, 0), turn("b", 30_000, 0, { direction: 1, turns: 2 })])).toBe(true);
    expect(closed([turn("a", 0, 0), turn("b", 30_000, 90)])).toBe(false);
    expect(closed([turn("a", 0, 0, undefined, LIFT), turn("b", 30_000, 360, undefined, LIFT)])).toBe(false);
  });

  it("多圈不算超行程，超速照样报", () => {
    // 绑了电机才查速度
    const bound = sequenceValidationContextFromSetup({
      setup: { controlledObjects: objects, motors: [{ controlledObjectId: TABLE, params: { maxAxisVelocity: 500 } }] },
    } as never);
    const issues = (durationMs: number) => validateActionSequence(
      sequenceOf([turn("a", 0, 0), turn("b", durationMs, 0, { direction: 1, turns: 2 })]), bound,
    ).filter((issue) => issue.severity === "error").map((issue) => issue.code);
    expect(issues(60_000)).toEqual([]);
    expect(issues(2000)).not.toEqual([]);
  });
});

describe("下发", () => {
  it("非强制写 0–360° 的目标和方向，强制写累计角度", () => {
    const blocks = [turn("a", 0, 350), turn("b", 4000, 10)];
    const nonforced = compilePlcAction(sequenceOf(blocks), validation).models[0]!.timeBlockList;
    expect(nonforced.map((frame) => [frame.virtualAxis[0]!.pos, frame.virtualAxis[0]!.dir])).toEqual([[350, 0], [10, 1]]);
    const curve = compilePlcAction(sequenceOf(blocks, true), validation).timelines[0]!.segments;
    expect([curve[0]!.position, curve.at(-1)!.position]).toEqual([350, 370]);
  });

  const gate = (sequence: ActionSequenceConfig, h: number) => evaluateStartGate({
    sequence, objects, motors: [], nearest: false, reverse: false,
    telemetryByObjectId: new Map([[TABLE, { h, p: 0, y: 0 }], [SWING, { h: 1000, p: 0, y: h }]]),
  });

  it("非强制跨 0° 的短弧能算出准备方案，偏转也一样", () => {
    const table = gate(sequenceOf([turn("a", 0, 10), turn("b", 4000, 350)]), 355);
    expect(table).toMatchObject({ status: "transition", plan: { members: [{ axes: [{ from: 355, to: 370, entryMove: { pos: 10 } }, {}, {}] }] } });
    const yaw = (id: string, atMs: number, v3: number): PoseBlock =>
      ({ id, kind: "pose", objectId: SWING, atMs, pose: { v1: 1000, v2: 0, v3 } });
    const swingGate = gate(sequenceOf([yaw("a", 0, 10), yaw("b", 20_000, 350)]), 0);
    expect(swingGate).toMatchObject({ status: "transition" });
    if (swingGate.status !== "transition") return;
    expect(swingGate.plan.members[0]!.axes[2]).toMatchObject({ from: 0, to: 10, entryMove: { pos: 10 } });
  });

  it("强制跨过 0°、转过一圈的都能准备", () => {
    // 默认短弧 0 → 270 是反转 90°：曲线抬到 360 → 270，没有负数
    expect(gate(sequenceOf([turn("a", 0, 0), turn("b", 9000, 270)], true), 0)).toMatchObject({ status: "at-start" });
    expect(gate(sequenceOf([turn("a", 0, 350), turn("b", 4000, 10)], true), 350)).toMatchObject({ status: "at-start" });
  });

  it("只拦非强制里差 1° 转满整圈的，中间不停的几段按总转角看", () => {
    const problem = (blocks: TimelineBlock[], forced = false) =>
      uncertainRotaryMotion(resolveActionSequence(sequenceOf(blocks, forced)), forced, () => "转台");
    const almost = [turn("a", 0, 0), turn("b", 20_000, 200, { direction: 1 }), turn("c", 40_000, 359, { direction: 1 })];
    expect(problem(almost)).toBe("「转台」有一段差 1° 转满整圈，可能多转或少转一圈，请把目标改开 1°");
    expect(problem(almost, true)).toBeNull();
    expect(problem([almost[0]!, { ...almost[1]!, passSpeeds: { v1: 0 } } as PoseBlock, almost[2]!])).toBeNull();
    expect(problem([turn("a", 0, 0), turn("b", 40_000, 270, { direction: 1, turns: 2 })])).toBeNull();
    expect(problem([turn("a", 0, 0, undefined, LIFT), turn("b", 20_000, 359, undefined, LIFT)])).toBeNull();
  });
});
