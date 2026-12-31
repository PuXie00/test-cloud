import { describe, expect, it } from "vitest";
import { fixtureSequence } from "@/app/project/action-sequence/nearest-start.fixture";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import type { ProjectDocument } from "@/app/project/project-document-types";
import { buildActionCardSeed, sequenceEndMs, sequenceTotalMs } from "./action-card-seed";
import { DEFAULT_SLOT_RUN_OPTIONS, type FaderSlotState } from "./use-executor-slots";

const sequence = fixtureSequence(true);
const document = { motion: { actionSequences: [sequence], programs: [] } } as unknown as ProjectDocument;
const deviceId = [...sequenceObjectIds(sequence)].sort((left, right) => left - right);
const totalMs = resolveActionSequence(sequence).totalMs;

const slot = (overrides: Partial<FaderSlotState> = {}): FaderSlotState => ({
  index: 2,
  label: "F3",
  chapterId: "ch-2",
  itemIndex: 14,
  itemKey: `ch-2#14#${sequence.id}`,
  entryId: "entry-14",
  channelNote: "",
  nextSequence: null,
  queuePosition: 0,
  queueLength: 1,
  sequence: { id: sequence.id, name: sequence.name, durationMs: totalMs },
  faderValue: 80,
  phase: "idle",
  isBusy: false,
  runOptions: { ...DEFAULT_SLOT_RUN_OPTIONS, reverse: true },
  startPlan: null,
  preparedPoses: null,
  maxSpeedPercent: null,
  readySpeedPercent: null,
  speedPercent: 80,
  ...overrides,
});

describe("sequenceTotalMs", () => {
  it("is the resolved sequence duration, or undefined without a sequence", () => {
    expect(sequenceTotalMs(sequence)).toBe(totalMs);
    expect(sequenceTotalMs(undefined)).toBeUndefined();
  });
});

describe("sequenceEndMs", () => {
  const authored = (blocks: ActionSequenceConfig["blocks"]): ActionSequenceConfig => ({ ...sequence, blocks, segments: [] });
  const pose = (id: string, objectId: number, atMs: number) => ({ kind: "pose" as const, id, objectId, atMs, pose: { v1: atMs / 10 } });
  const io = { kind: "instruction" as const, id: "io", presetId: "set-enabled", objectId: 1, atMs: 9_000, instr: { enabled: true } };

  it("正向停在最后一个位姿，不算末尾的指令；反向停在第一个位姿", () => {
    const later = authored([pose("a", 1, 1_000), pose("b", 1, 6_000), pose("c", 2, 2_000), pose("d", 2, 4_000), io] as ActionSequenceConfig["blocks"]);
    expect(sequenceTotalMs(later)).toBe(9_000);
    expect(sequenceEndMs(later, false)).toBe(6_000);
    expect(sequenceEndMs(later, true)).toBe(1_000);
  });

  it("只有一个位姿的模型陪到序列结束，和就近算法的末帧一致", () => {
    expect(sequenceEndMs(authored([pose("a", 1, 0), io] as ActionSequenceConfig["blocks"]), false)).toBe(9_000);
    expect(sequenceEndMs(undefined, false)).toBeUndefined();
  });
});

describe("buildActionCardSeed", () => {
  it("only assigns repeated references to a uniquely identifiable executor", () => {
    const other = slot({ index: 0, itemKey: "other" });
    expect(buildActionCardSeed(sequence.id, document, [other, slot()]).source).toEqual({ kind: "external" });
    expect(buildActionCardSeed(sequence.id, document, [other, slot({ phase: "ready" })]).source)
      .toEqual({ kind: "fader", slotIndex: 2, itemKey: `ch-2#14#${sequence.id}` });
  });
  it("takes name, duration and devices from the sequence, and source, speed and direction from its slot", () => {
    expect(buildActionCardSeed(sequence.id, document, [slot()])).toEqual({
      name: sequence.name,
      source: { kind: "fader", slotIndex: 2, itemKey: `ch-2#14#${sequence.id}` },
      speedPercent: 80,
      sequenceId: sequence.id,
      sequenceHandle: { actionId: sequence.id, deviceId, loopCount: 1 },
      trajectoryMode: true,
      totalMs,
      endMs: sequenceEndMs(sequence, true),
      reverse: true,
    });
  });

  it("GO 回执前先有上报时，只算这次准备带上的模型", () => {
    const members = deviceId.slice(1);
    expect(buildActionCardSeed(sequence.id, document, [slot({ phase: "ready", members })]).sequenceHandle.deviceId).toEqual(members);
  });

  it("marks the action external when no slot holds the sequence", () => {
    const seed = buildActionCardSeed(sequence.id, document, [slot({ sequence: null })]);
    expect(seed.source).toEqual({ kind: "external" });
    expect(seed.speedPercent).toBe(100);
    expect(seed).not.toHaveProperty("reverse");
    expect(seed.totalMs).toBe(totalMs);
  });

  it("重启后错峰引用缺少准备记录时不能把末次出发时间当成结束时间", () => {
    const ref = buildSequenceRefBlock({
      id: 42, name: "错峰", trajectoryMode: false, segments: [],
      blocks: [
        { kind: "pose", id: "a", objectId: 1, atMs: 0, pose: { v1: 3000 } },
        { kind: "pose", id: "b", objectId: 2, atMs: 100_000, pose: { v1: 2000 } },
      ],
    }, { id: "ref", atMs: 30_000 });
    const parent = { ...sequence, blocks: [ref], segments: [] };
    const project = { ...document, motion: { ...document.motion, actionSequences: [parent] } };
    expect(buildActionCardSeed(parent.id, project, [])).not.toHaveProperty("totalMs");
    const prepared = slot({ referenceMotion: { sequence, fingerprint: "prepared", totalMs: 162_000 } });
    expect(buildActionCardSeed(parent.id, project, [prepared]).totalMs).toBe(162_000);
  });

  it("still yields a stoppable card for an action the project does not know", () => {
    expect(buildActionCardSeed(7, document, [slot()])).toEqual({
      name: "动作 7",
      source: { kind: "external" },
      speedPercent: 100,
      sequenceHandle: { actionId: 7 },
    });
    expect(buildActionCardSeed(7, undefined, []).sequenceHandle).toEqual({ actionId: 7 });
  });
});
