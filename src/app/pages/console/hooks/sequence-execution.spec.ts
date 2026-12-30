import { afterEach, describe, expect, it, vi } from "vitest";
const hardware = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/app/panel/panel-events", () => ({ panel: { isHardwareEnabled: () => hardware.enabled } }));
import { compilePlcAction } from "@/app/project/action-sequence/compile-plc-action";
import { createDefaultAxisProfiles } from "@/app/project/action-sequence/motion-profile";
import { toActionDataSaveItems } from "@/app/project/action-sequence/plc-action-payload";
import type { NearestStartPlan } from "@/app/project/action-sequence/nearest-start";
import { planSingleFrame } from "@/app/project/action-sequence/single-frame";
import { adjustSequenceSpeed, createSpeedSender } from "./sequence-speed";
import { SPEED_CEILING_PERCENT } from "./speed-cap";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import type { ControlledObjectConfig, ProjectDocument } from "@/app/project/project-document-types";
import {
  cancelPreparedSequence,
  createCsocketSequenceTransport,
  createLocalSequenceTransport,
  downloadSequence,
  getSequenceTransport,
  goSequence,
  mapFaderPercentToSpeedScale,
  PlcCommandError,
  readySequence,
  releaseSequence,
  resolveSequenceSpeedCap,
  sequenceReadyFingerprint,
  startLocalAuthoredSequence,
  stopSequence,
  type SequenceExecutionTransport,
} from "./sequence-execution";

const completeLimits = {
  v1: {
    min: -10_000,
    max: 10_000,
    maxVelocity: 10_000,
    minAccelTime: 0.2,
  },
};

const context = {
  objects: [{ id: 7, enabledVirtualAxes: ["v1"] as const, limits: completeLimits }],
};

const validSequence: ActionSequenceConfig = {
  id: 1,
  name: "Seq",
  trajectoryMode: true,
  // 两个位姿：只有一个就是单帧了
  blocks: [
    {
      id: "start",
      kind: "pose",
      objectId: 7,
      atMs: 0,
      pose: { v1: 500, v2: 0, v3: 0 },
    },
    {
      id: "pose",
      kind: "pose",
      objectId: 7,
      atMs: 1000,
      pose: { v1: 500, v2: 0, v3: 0 },
    },
  ],
  segments: [],
};

const invalidSequence: ActionSequenceConfig = {
  ...validSequence,
  blocks: [
    {
      id: "pose",
      kind: "pose",
      objectId: 7,
      atMs: -1,
      pose: { v1: 500, v2: 0, v3: 0 },
    },
  ],
};

const commandOnlySequence: ActionSequenceConfig = {
  id: 3,
  name: "Cmd",
  trajectoryMode: false,
  blocks: [
    {
      id: "enable",
      kind: "instruction",
      presetId: "set-enabled",
      objectId: 7,
      atMs: 1000,
      instr: { enabled: true },
    },
  ],
  segments: [],
};

type InstrumentedTransport = SequenceExecutionTransport & {
  calls: string[];
  saveAction: ReturnType<typeof vi.fn>;
  syncCall: ReturnType<typeof vi.fn>;
  stopAction: ReturnType<typeof vi.fn>;
};

const createTransport = (): InstrumentedTransport => {
  const calls: string[] = [];
  return {
    calls,
    saveAction: vi.fn(async () => {
      calls.push("save");
    }),
    syncCall: vi.fn(async () => {
      calls.push("sync");
    }),
    stopAction: vi.fn().mockResolvedValue(undefined),
  };
};

const createMockCsocketApi = (saveResult: unknown) => ({
  actionReady: vi.fn().mockResolvedValue(saveResult),
  actionGo: vi.fn().mockResolvedValue({ success: true, data: [] }),
  actionStop: vi.fn().mockResolvedValue({ success: true, data: [] }),
  actionCancelPrepare: vi.fn().mockResolvedValue({ success: true, data: [] }),
});

const fixtureObject = (): ControlledObjectConfig => ({
  id: 7,
  name: "O7",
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
  driveAxes: [{ key: "0" }],
  maxAxisVelocity: 200,
  motionParams: {},
  params: {},
});

const documentWithSequence = (sequence: ActionSequenceConfig): ProjectDocument => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [fixtureObject()];
  document.motion.actionSequences = [sequence];
  return document;
};

describe("downloadSequence", () => {
  it("refuses download when validation has blocking errors", async () => {
    const transport: SequenceExecutionTransport = {
      saveAction: vi.fn(),
      syncCall: vi.fn(),
      stopAction: vi.fn(),
    };
    const result = await downloadSequence(invalidSequence, context, transport);
    expect(result).toEqual({ ok: false, reason: "validation", issues: expect.any(Array) });
    expect(transport.saveAction).not.toHaveBeenCalled();
  });

  it("passes compiled save items with actionId and no actionNo", async () => {
    const transport = createTransport();
    const downloaded = await downloadSequence(validSequence, context, transport);
    // 强制轨迹：准备时 1006 要用的物体、循环、速度一起带上（速度缺省 100%）
    const expected = toActionDataSaveItems(
      compilePlcAction(validSequence, context),
      validSequence.id,
      validSequence.trajectoryMode,
    ).map((item) => ({ ...item, deviceId: [7], loopCount: 1, speedScale: 1 }));
    expect(transport.saveAction).toHaveBeenCalledWith(expected);
    expect(downloaded).toEqual({
      ok: true,
      actionId: validSequence.id,
      sequenceId: validSequence.id,
      modelIds: expect.any(Array),
    });
    expect(expected[0]).not.toHaveProperty("actionNo");
    expect(expected[0]?.actionId).toBe(validSequence.id);
    expect(expected[0]?.trajectoryMode).toBe(true);
    expect(expected[0]?.modelList.length).toBeGreaterThan(0);
    expect(expected[0]?.IOBlockList).toEqual([]);
    expect(expected[0]?.safeGroup).toBe(1);
    expect(expected[0]?.runDirection).toBe(true);
  });

  it("collects command-only model IDs from io blocks and reaches saveAction", async () => {
    const transport = createTransport();
    const downloaded = await downloadSequence(commandOnlySequence, context, transport);
    expect(downloaded).toMatchObject({ ok: true, modelIds: [7] });
    expect(transport.saveAction).toHaveBeenCalled();
    const compiled = compilePlcAction(commandOnlySequence, context);
    expect(compiled.timelines).toEqual([]);
    expect(compiled.ioBlocks.map((block) => block.params.params[0]?.deviceId)).toEqual([7]);
  });

  it("forwards complete axis limits so a moving sequence can compile", async () => {
    const transport = createTransport();
    const moving: ActionSequenceConfig = {
      ...validSequence,
      blocks: [
        { id: "start", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
        { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 100, v2: 0, v3: 0 } },
      ],
      segments: [{
        fromRef: "start",
        toRef: "end",
        settings: {
          profiles: createDefaultAxisProfiles(1000),
        },
      }],
    };
    const downloaded = await downloadSequence(moving, context, transport);
    expect(downloaded.ok).toBe(true);
    expect(transport.saveAction).toHaveBeenCalled();
  });

  it("builds the move table for the run direction", async () => {
    const moving: ActionSequenceConfig = {
      ...validSequence,
      blocks: [
        { id: "start", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
        { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 100, v2: 0, v3: 0 } },
      ],
      segments: [{
        fromRef: "start",
        toRef: "end",
        settings: { profiles: createDefaultAxisProfiles(1000) },
      }],
    };
    const forward = createTransport();
    const reverse = createTransport();
    await downloadSequence(moving, context, forward, null, 1, true);
    await downloadSequence(moving, context, reverse, null, 1, false);
    const blocksOf = (transport: InstrumentedTransport) =>
      transport.saveAction.mock.calls[0]?.[0][0].modelList[0].timeBlockList as Array<{
        time: number;
        virtualAxis: Array<{ pos: number; dir: number; vel: number; accVel: number; decVel: number; passVel: number }>;
      }>;
    // 正向 C++ 在 0 帧取 1000 帧去 100；反向在 1000 帧取 0 帧回 0，速度相同
    const forwardBlocks = blocksOf(forward);
    const reverseBlocks = blocksOf(reverse);
    expect(forwardBlocks.map((block) => block.time)).toEqual([0, 1000]);
    expect(forwardBlocks[0]?.virtualAxis[0]).toMatchObject({ pos: 0, vel: 0 });
    expect(forwardBlocks[1]?.virtualAxis[0]).toMatchObject({ pos: 100, passVel: 0 });
    expect(reverseBlocks[0]?.virtualAxis[0]).toMatchObject({ pos: 0, passVel: 0 });
    expect(reverseBlocks[1]?.virtualAxis[0]).toMatchObject({ pos: 100, vel: 0 });
    expect(reverseBlocks[0]?.virtualAxis[0]?.vel).toBe(forwardBlocks[1]?.virtualAxis[0]?.vel);
  });
  it("fills an axis the sequence does not control with the live value", async () => {
    const transport = createTransport();
    const moving: ActionSequenceConfig = {
      ...validSequence,
      trajectoryMode: false,
      blocks: [
        { id: "start", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0 } },
        { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 100 } },
      ],
    };
    await downloadSequence(
      moving,
      {
        objects: [
          { id: 7, enabledVirtualAxes: ["v1", "v2"] as const, limits: { v1: completeLimits.v1, v2: completeLimits.v1 } },
        ],
        livePoseByObjectId: new Map([[7, { v1: 3, v2: 12.5, v3: 0 }]]),
      },
      transport,
    );
    const [, block] = transport.saveAction.mock.calls[0]?.[0][0].modelList[0].timeBlockList ?? [];
    expect(block?.virtualAxis[0]).toMatchObject({ pos: 100, passVel: 0 });
    expect(block?.virtualAxis[1]).toEqual({ pos: 12.5, dir: 0, vel: 0, accVel: 0, decVel: 0, passVel: 0 });
  });
});

describe("readySequence", () => {
  it("循环与单次使用不同的准备指纹，未设置循环和关闭循环等价", () => {
    expect(sequenceReadyFingerprint({ ...validSequence, loop: true })).not.toBe(sequenceReadyFingerprint(validSequence));
    expect(sequenceReadyFingerprint({ ...validSequence, loop: false })).toBe(sequenceReadyFingerprint(validSequence));
  });

  it("过渡速度或加减速度变更后，旧的准备指纹失效", () => {
    const fingerprint = (speed: number, acceleration: number) =>
      sequenceReadyFingerprint({ ...validSequence, transitionDefaultsByObject: { 7: { speed, acceleration } } });
    expect(fingerprint(20, 30)).not.toBe(sequenceReadyFingerprint(validSequence));
    expect(fingerprint(20, 30)).not.toBe(fingerprint(10, 30));
    expect(fingerprint(20, 30)).not.toBe(fingerprint(20, 10));
  });

  it("saves without syncing and returns a content fingerprint", async () => {
    const transport = createTransport();
    const readied = await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      transport,
    });

    expect(transport.calls).toEqual(["save"]);
    expect(transport.syncCall).not.toHaveBeenCalled();
    expect(readied).toEqual({
      ok: true,
      name: "Seq",
      sequenceHandle: { actionId: validSequence.id },
      fingerprint: sequenceReadyFingerprint(validSequence),
      speedPercent: 100,
    });
  });

  it("sends the fader speed, loop count and devices for the forced 1006, capped by the speed range", async () => {
    const transport = createTransport();
    const readied = await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      faderPercent: 150,
      maxSpeedPercent: 120,
      startPlan: {
        forced: true,
        nearest: true,
        direction: 1,
        startMode: "nearest",
        targetFrameMs: 400,
        transitionSec: 1,
        prepareTimeMs: 1000,
        loopCount: 0,
        motorLimitScale: null,
        members: [],
      },
      transport,
    });
    expect(readied).toMatchObject({ ok: true, speedPercent: 120 });
    const items = transport.saveAction.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(0);
    // 就近计划的实际循环配置优先
    expect(items.every((item) => item.speedScale === 1.2 && item.loopCount === 0)).toBe(true);
    expect(items.every((item) => JSON.stringify(item.deviceId) === "[7]")).toBe(true);
  });

  it("leaves the 1006 fields off non-forced items", async () => {
    const transport = createTransport();
    const nonForced = { ...validSequence, trajectoryMode: false };
    await readySequence({
      document: documentWithSequence(nonForced),
      sequenceId: nonForced.id,
      faderPercent: 80,
      transport,
    });
    const items = transport.saveAction.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((item) => "speedScale" in item || "loopCount" in item || "deviceId" in item)).toBe(false);
  });

  it("attaches the start plan to every saved item only when one is given", async () => {
    const startPlan = {
      forced: true,
      nearest: false,
      direction: 1 as const,
      startMode: "boundary" as const,
      targetFrameMs: 0,
      transitionSec: 2,
      prepareTimeMs: 2000,
      loopCount: 1,
      motorLimitScale: null,
      members: [],
    };
    const withPlan = createTransport();
    await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      startPlan,
      transport: withPlan,
    });
    const items = withPlan.saveAction.mock.calls[0]?.[0] as Array<{ startPlan?: unknown }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.startPlan === startPlan)).toBe(true);

    const withoutPlan = createTransport();
    await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      transport: withoutPlan,
    });
    const plain = withoutPlan.saveAction.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(plain.every((item) => !("startPlan" in item))).toBe(true);
    expect(plain.every((item) => item.safeGroup === 1)).toBe(true);
    expect(plain.every((item) => item.runDirection === true)).toBe(true);

    const closed = createTransport();
    await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      safeGroup: 0,
      runDirection: false,
      transport: closed,
    });
    const closedItems = closed.saveAction.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(closedItems.every((item) => item.safeGroup === 0)).toBe(true);
    expect(closedItems.every((item) => item.runDirection === false)).toBe(true);
  });

  it("does not save when download validation fails", async () => {
    const transport = createTransport();
    const readied = await readySequence({
      document: documentWithSequence(invalidSequence),
      sequenceId: invalidSequence.id,
      transport,
    });
    expect(readied.ok).toBe(false);
    expect(transport.saveAction).not.toHaveBeenCalled();
    expect(transport.syncCall).not.toHaveBeenCalled();
  });

  it("saves through window.csocketApi when no transport is passed", async () => {
    const api = createMockCsocketApi({ success: true, data: [{ actionId: validSequence.id }] });
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const readied = await readySequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
      });
      expect(readied).toMatchObject({ ok: true, plcConfirmed: true });
      expect(api.actionReady).toHaveBeenCalledTimes(1);
      expect(api.actionGo).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("simulates Ready success when saveAction throws", async () => {
    const transport = createTransport();
    transport.saveAction.mockRejectedValueOnce(new Error("PLC disconnected"));
    const readied = await readySequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      transport,
    });
    expect(readied).toEqual({
      ok: true,
      name: "Seq",
      sequenceHandle: { actionId: validSequence.id },
      fingerprint: sequenceReadyFingerprint(validSequence),
      speedPercent: 100,
    });
  });

  it("simulates Ready success when csocket save fails", async () => {
    const api = createMockCsocketApi({
      ok: false,
      code: "PLC_DOWN",
      message: "csocket actionDataSave failed",
    });
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const readied = await readySequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
      });
      expect(readied).toEqual({
        ok: true,
        name: "Seq",
        sequenceHandle: { actionId: validSequence.id },
        fingerprint: sequenceReadyFingerprint(validSequence),
        speedPercent: 100,
      });
      expect(api.actionReady).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("单帧", () => {
  const objects = [1, 2].map((id): ControlledObjectConfig => ({
    ...fixtureObject(), id, name: `模型 ${id}`, motionParams: { h: { ...MOTION_DEFAULTS.move, maxAngle: 8000 } },
  }));
  const sceneOf = (trajectoryMode: boolean) => {
    const document = documentWithSequence({
      id: 1, name: "景片就位", trajectoryMode, segments: [],
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 3000 } },
        { id: "b", kind: "pose", objectId: 2, atMs: 100_000, pose: { v1: 2000 } },
      ],
    });
    document.setup.controlledObjects = objects;
    const plan = planSingleFrame({
      sequence: document.motion.actionSequences[0]!, objects, motors: [], livePoses: new Map([[1, { v1: 0 }], [2, { v1: 500 }]]),
    });
    if (plan.status !== "ready") throw new Error(JSON.stringify(plan));
    return { document, run: plan.run };
  };
  const saved = (transport: InstrumentedTransport) => transport.saveAction.mock.calls[0]![0][0];

  it("没有按实机位置算出发表就不准备，免得两台一起走", async () => {
    const transport = createTransport();
    const readied = await readySequence({ document: sceneOf(false).document, sequenceId: 1, transport });
    expect(readied).toMatchObject({ ok: false, message: "单帧动作没有按实机位置计算，无法准备" });
    expect(transport.saveAction).not.toHaveBeenCalled();
  });

  it("非强制准备：帧表带着出发时刻，接入计划固定从 0 开始", async () => {
    const transport = createTransport();
    const { document, run } = sceneOf(false);
    const readied = await readySequence({ document, sequenceId: 1, singleFrame: run, runDirection: false, faderPercent: 40, transport });
    expect(readied).toMatchObject({ ok: true, speedPercent: 100, fingerprint: sequenceReadyFingerprint(document.motion.actionSequences[0]!) });
    const item = saved(transport);
    expect(item).toMatchObject({ actionId: 1, trajectoryMode: false, runDirection: true, totalDuration: 132_000 });
    expect(item.modelList[1].timeBlockList.map((frame: { time: number }) => frame.time)).toEqual([0, 100_000, 132_000]);
    expect(item.startPlan).toMatchObject({ startMode: "at-start", targetFrameMs: 0, prepareTimeMs: 0, loopCount: 1 });
  });

  it("强制准备：曲线和 1006 参数一起带上，速度固定 100%", async () => {
    const transport = createTransport();
    const { document, run } = sceneOf(true);
    await readySequence({ document, sequenceId: 1, singleFrame: run, runDirection: false, faderPercent: 40, safeGroup: 1, transport });
    const item = saved(transport);
    expect(item).toMatchObject({ trajectoryMode: true, runDirection: true, safeGroup: 1, deviceId: [1, 2], loopCount: 1, speedScale: 1 });
    expect(item.timelineList[1].segmentList.map((row: { startTime: number }) => row.startTime)).toEqual([0, 100_000, 102_000, 130_000, 132_000]);
  });

  it("GO 只有正向、原速、走一次，槽上的反向和推子不算", async () => {
    const transport = createTransport();
    const { document, run } = sceneOf(false);
    const started = await goSequence({ document, sequenceId: 1, startPlan: run.startPlan, reverse: true, faderPercent: 300, transport });
    expect(started).toMatchObject({ ok: true, speedPercent: 100, sequenceHandle: { deviceId: [1, 2], loopCount: 1 } });
    expect(transport.syncCall).toHaveBeenCalledWith(expect.objectContaining({ runDirection: 1, speedScale: 1, loopCount: 1 }));
  });
});

describe("readySequence PLC rejection", () => {
  it("外部启动要求 PLC 回执，纯软件手动排练仍可离线", async () => {
    const args = { document: documentWithSequence(validSequence), sequenceId: validSequence.id };
    const local = createLocalSequenceTransport();
    const ready = await readySequence({ ...args, transport: local });
    expect(ready.ok && ready.plcConfirmed).toBeFalsy();
    expect(await goSequence({ ...args, transport: local })).toMatchObject({ ok: true });
    expect(await goSequence({ ...args, transport: local, requirePlcAck: true })).toMatchObject({ ok: false });

    const api = createMockCsocketApi({ success: false, code: "SEND_FAILED" });
    const transport = createCsocketSequenceTransport(api);
    const simulated = await readySequence({ ...args, transport });
    expect(simulated.ok).toBe(true);
    expect(simulated.ok && simulated.plcConfirmed).toBeFalsy();
    api.actionGo.mockResolvedValueOnce({ success: false, code: "SEND_FAILED" });
    expect(await goSequence({ ...args, transport, requirePlcAck: true })).toMatchObject({ ok: false });
    expect(await goSequence({ ...args, transport, requirePlcAck: true })).toMatchObject({ ok: true });
  });

  it.each(["missing", "disconnected", "malformed"])("hardware mode rejects %s PLC acknowledgements for Ready and GO", async (failure) => {
    const api = createMockCsocketApi(failure === "malformed" ? [] : { ok: false, message: "PLC offline" });
    api.actionGo.mockResolvedValue(failure === "malformed" ? [] : { ok: false, message: "PLC offline" });
    api.actionCancelPrepare.mockResolvedValue(failure === "malformed" ? [] : { ok: false, message: "PLC offline" });
    hardware.enabled = true;
    vi.stubGlobal("window", failure === "missing" ? {} : { csocketApi: api });
    try {
      const args = { document: documentWithSequence(validSequence), sequenceId: validSequence.id };
      expect(await readySequence(args)).toMatchObject({ ok: false });
      expect(await goSequence(args)).toMatchObject({ ok: false });
      expect(await cancelPreparedSequence({ actionId: validSequence.id, trajectoryMode: true, deviceId: [1] })).toMatchObject({ ok: false });
    } finally {
      hardware.enabled = false;
      vi.unstubAllGlobals();
    }
  });
  it("reports a Ready the PLC rejects instead of marking it ready", async () => {
    const api = createMockCsocketApi([{ success: false, code: 3, message: "物体未耦合" }]);
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const readied = await readySequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
      });
      expect(readied).toEqual({ ok: false, toast: "error", message: "动作准备失败：物体未耦合" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports download errors returned in the array reply", async () => {
    const api = createMockCsocketApi([
      { success: true, data: [{ actionId: 1, errorCount: 1, errorCode: [7] }] },
    ]);
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const readied = await readySequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
      });
      expect(readied).toMatchObject({ ok: false, toast: "error" });
      expect(readied.ok ? "" : readied.message).toMatch(/errorCount=1/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts a successful array reply as ready", async () => {
    const api = createMockCsocketApi([{ success: true, code: 0, message: "", data: [] }]);
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const readied = await readySequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
      });
      expect(readied.ok).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("cancelPreparedSequence", () => {
  const handle = { actionId: 4, trajectoryMode: true, deviceId: [7, 8] };

  it("sends actionCancelPrepare for the prepared action", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    await expect(cancelPreparedSequence(handle, createCsocketSequenceTransport(api))).resolves.toEqual({
      ok: true,
    });
    expect(api.actionCancelPrepare).toHaveBeenCalledWith([handle]);
    expect(api.actionStop).not.toHaveBeenCalled();
  });

  it("keeps the prepare when the PLC rejects the cancel", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionCancelPrepare.mockResolvedValueOnce([{ success: false, code: 2, message: "动作不存在" }]);
    await expect(cancelPreparedSequence(handle, createCsocketSequenceTransport(api))).resolves.toEqual({
      ok: false,
      toast: "error",
      message: "取消准备失败：动作不存在",
    });
  });

  it("treats an unreachable PLC as canceled", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionCancelPrepare.mockResolvedValueOnce([
      { success: false, code: "SEND_FAILED", message: "SEND_FAILED" },
    ]);
    await expect(cancelPreparedSequence(handle, createCsocketSequenceTransport(api))).resolves.toEqual({
      ok: true,
    });
  });
});

describe("releaseSequence", () => {
  const handle = { actionId: 4, trajectoryMode: false, deviceId: [7] };

  it("sends the stop for the action", async () => {
    const transport = createTransport();
    await expect(releaseSequence(handle, transport)).resolves.toEqual({ ok: true });
    expect(transport.stopAction).toHaveBeenCalledWith(handle);
  });

  it("reports a release the PLC rejects", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionStop.mockResolvedValueOnce([{ success: false, code: 2, message: "动作不存在" }]);
    await expect(releaseSequence(handle, createCsocketSequenceTransport(api))).resolves.toEqual({
      ok: false,
      toast: "error",
      message: "上一条动作释放失败：动作不存在",
    });
  });

  it("treats an unreachable PLC as released", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionStop.mockResolvedValueOnce([{ success: false, code: "SEND_FAILED", message: "SEND_FAILED" }]);
    await expect(releaseSequence(handle, createCsocketSequenceTransport(api))).resolves.toEqual({ ok: true });
  });
});

const movingSequence: ActionSequenceConfig = {
  ...validSequence,
  blocks: [
    { id: "a", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
    { id: "b", kind: "pose", objectId: 7, atMs: 2000, pose: { v1: 500, v2: 0, v3: 0 } },
  ],
};

const preparePlan: NearestStartPlan = {
  forced: true,
  nearest: false,
  direction: 1,
  startMode: "boundary",
  targetFrameMs: 0,
  transitionSec: 1.632993161855452,
  prepareTimeMs: 1633,
  loopCount: 1,
  motorLimitScale: 1,
  members: [
    {
      objectId: 7,
      from: { v1: 120, v2: 0, v3: 0 },
      target: { v1: 0, v2: 0, v3: 0 },
      axes: [
        {
          axis: "v1",
          from: 120,
          to: 0,
          velocity: 146.96938456699073,
          acceleration: 180,
          deceleration: 180,
          durationSec: 1.632993161855452,
        },
      ],
      arrivalSec: 1.632993161855452,
      waitSec: 0,
    },
  ],
};

describe("goSequence", () => {
  it("sends the prepare time, per-device V/A and loop count of the nearest plan", async () => {
    const transport = createTransport();
    await goSequence({
      document: documentWithSequence({ ...validSequence, loop: true }),
      sequenceId: validSequence.id,
      startPlan: preparePlan,
      transport,
    });
    expect(transport.syncCall).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedCurveTimeMs: 0,
        prepareTimeMs: 1633,
        // 曲线不闭合时算法回退为单次，按算法的循环配置下发
        loopCount: 1,
        prepareDevices: [
          {
            deviceId: 7,
            velocityH: 146.96938456699073,
            accelerationH: 180,
            velocityP: 0,
            accelerationP: 0,
            velocityY: 0,
            accelerationY: 0,
          },
        ],
      }),
    );
  });

  it("caps the fader speed at the speed range", async () => {
    const transport = createTransport();
    const started = await goSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      faderPercent: 150,
      maxSpeedPercent: 120,
      transport,
    });
    expect(transport.syncCall).toHaveBeenCalledWith(expect.objectContaining({ speedScale: 1.2 }));
    expect(started).toMatchObject({ ok: true, speedPercent: 120 });
  });

  it("syncs without saving and uses the fader speedScale", async () => {
    const transport = createTransport();
    const started = await goSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      faderPercent: 150,
      transport,
    });

    expect(transport.calls).toEqual(["sync"]);
    expect(transport.saveAction).not.toHaveBeenCalled();
    expect(transport.syncCall).toHaveBeenCalledWith({
      actionId: validSequence.id,
      startTimestamp: expect.any(Number),
      speedScale: 1.5,
      trajectoryMode: true,
      loopCount: 1,
      deviceId: [7],
      runDirection: 1,
    });
    expect(started).toEqual({
      ok: true,
      name: "Seq",
      speedPercent: 150,
      sequenceHandle: { actionId: validSequence.id, deviceId: [7], loopCount: 1 },
    });
  });

  it("sends PLC runDirection 2 when reverse is on", async () => {
    const transport = createTransport();
    await goSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      reverse: true,
      transport,
    });
    expect(transport.syncCall).toHaveBeenCalledWith(
      expect.objectContaining({ runDirection: 2 }),
    );
  });

  it("simulates GO success when syncCall throws", async () => {
    const transport = createTransport();
    transport.syncCall.mockRejectedValueOnce(new Error("PLC disconnected"));
    const started = await goSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      faderPercent: 80,
      transport,
    });
    expect(started).toEqual({
      ok: true,
      name: "Seq",
      speedPercent: 80,
      sequenceHandle: { actionId: validSequence.id, deviceId: [7], loopCount: 1 },
    });
  });

  it("simulates GO success when the PLC is not reachable", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionGo.mockResolvedValueOnce([{ success: false, code: "SEND_FAILED", message: "SEND_FAILED" }]);
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const started = await goSequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
        faderPercent: 100,
      });
      expect(started).toEqual({
        ok: true,
        name: "Seq",
        speedPercent: 100,
        sequenceHandle: { actionId: validSequence.id, deviceId: [7], loopCount: 1 },
      });
      expect(api.actionGo).toHaveBeenCalledTimes(1);
      expect(api.actionGo.mock.calls[0]?.[0]?.[0]).toMatchObject({ loopCount: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports a GO the PLC rejects instead of pretending it started", async () => {
    const api = createMockCsocketApi({ success: true, data: [] });
    api.actionGo.mockResolvedValueOnce([{ success: false, code: 5, message: "模型未就绪" }]);
    vi.stubGlobal("window", { csocketApi: api });
    try {
      const started = await goSequence({
        document: documentWithSequence(validSequence),
        sequenceId: validSequence.id,
        faderPercent: 100,
      });
      expect(started).toEqual({ ok: false, toast: "error", message: "动作启动失败：模型未就绪" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends loopCount 0 when the sequence loops", async () => {
    const transport = createTransport();
    await goSequence({
      document: documentWithSequence({ ...validSequence, loop: true }),
      sequenceId: validSequence.id,
      transport,
    });
    expect(transport.syncCall).toHaveBeenCalledWith(
      expect.objectContaining({ loopCount: 0, deviceId: [7] }),
    );
  });

  it("scales a non-forced action from 100% to the fader speed before GO", async () => {
    const base = createTransport();
    const setSpeed = vi.fn(async () => {
      base.calls.push("speed");
    });
    const transport = { ...base, setSpeed };
    await goSequence({
      document: documentWithSequence({ ...validSequence, trajectoryMode: false }),
      sequenceId: validSequence.id,
      faderPercent: 80,
      reverse: true,
      transport,
    });
    expect(base.calls).toEqual(["speed", "sync"]);
    expect(setSpeed).toHaveBeenCalledWith({
      actionId: validSequence.id,
      trajectoryMode: false,
      prvSpeedScale: 1,
      speedScale: 0.8,
      runDirection: 2,
      loopCount: 1,
      deviceId: [7],
    });
  });

  it("does not scale a forced trajectory before GO", async () => {
    const setSpeed = vi.fn().mockResolvedValue(undefined);
    await goSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      faderPercent: 80,
      transport: { ...createTransport(), setSpeed },
    });
    expect(setSpeed).not.toHaveBeenCalled();
  });

  it("reports a pre-GO speed change the PLC rejects without sending GO", async () => {
    const transport = {
      ...createTransport(),
      setSpeed: vi.fn().mockRejectedValue(new PlcCommandError("调速失败", "3")),
    };
    const started = await goSequence({
      document: documentWithSequence({ ...validSequence, trajectoryMode: false }),
      sequenceId: validSequence.id,
      transport,
    });
    expect(started).toEqual({ ok: false, toast: "error", message: "动作启动失败：调速失败" });
    expect(transport.syncCall).not.toHaveBeenCalled();
  });
});

describe("startLocalAuthoredSequence", () => {
  it("saves then syncs without prepare and passes semantic trajectoryMode", async () => {
    const transport = createTransport();
    const started = await startLocalAuthoredSequence({
      document: documentWithSequence(validSequence),
      sequenceId: validSequence.id,
      transport,
    });

    expect(transport.calls).toEqual(["save", "sync"]);
    expect(transport.syncCall).toHaveBeenCalledWith({
      actionId: validSequence.id,
      startTimestamp: expect.any(Number),
      speedScale: 1,
      trajectoryMode: true,
      loopCount: 1,
      deviceId: [7],
      runDirection: 1,
    });
    expect(started).toEqual({
      ok: true,
      name: "Seq",
      speedPercent: 100,
      sequenceHandle: { actionId: validSequence.id, deviceId: [7], loopCount: 1 },
    });
    expect(started).not.toHaveProperty("durationMs");
  });

  it("does not sync when download validation fails", async () => {
    const transport = createTransport();
    const started = await startLocalAuthoredSequence({
      document: documentWithSequence(invalidSequence),
      sequenceId: invalidSequence.id,
      transport,
    });
    expect(started.ok).toBe(false);
    expect(transport.saveAction).not.toHaveBeenCalled();
    expect(transport.syncCall).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
  });
});

describe("stopSequence", () => {
  it("calls stopAction with actionId and trajectoryMode", async () => {
    const transport = createTransport();
    await stopSequence({ actionId: 12, trajectoryMode: true, deviceId: [7] }, transport);
    expect(transport.stopAction).toHaveBeenCalledWith({
      actionId: 12,
      trajectoryMode: true,
      deviceId: [7],
    });
    expect(transport.syncCall).not.toHaveBeenCalled();
  });
});

describe("mapFaderPercentToSpeedScale", () => {
  it("maps percent/100 and clamps to [0, system ceiling]", () => {
    expect(mapFaderPercentToSpeedScale(0)).toBe(0);
    expect(mapFaderPercentToSpeedScale(100)).toBe(1);
    expect(mapFaderPercentToSpeedScale(200)).toBe(2);
    expect(mapFaderPercentToSpeedScale(-40)).toBe(0);
    expect(mapFaderPercentToSpeedScale(SPEED_CEILING_PERCENT + 150)).toBe(SPEED_CEILING_PERCENT / 100);
  });
});

describe("createLocalSequenceTransport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not touch window.csocketApi", async () => {
    const actionReady = vi.fn();
    vi.stubGlobal("window", { csocketApi: { actionReady } });
    const transport = createLocalSequenceTransport();
    await expect(transport.saveAction([])).resolves.toBeUndefined();
    expect(actionReady).not.toHaveBeenCalled();
    await expect(
      transport.syncCall({
        actionId: 1,
        startTimestamp: 1,
        speedScale: 1,
        trajectoryMode: false,
        loopCount: 1,
        deviceId: [],
        runDirection: 1,
      }),
    ).resolves.toBeUndefined();
    await expect(
      transport.stopAction({ actionId: 1, trajectoryMode: false, deviceId: [] }),
    ).resolves.toBeUndefined();
    expect(actionReady).not.toHaveBeenCalled();
  });
});

describe("getSequenceTransport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses actionReady when window.csocketApi is present", async () => {
    const api = createMockCsocketApi({ success: true, data: [{ actionId: 1 }] });
    vi.stubGlobal("window", { csocketApi: api });
    await getSequenceTransport().saveAction([]);
    expect(api.actionReady).toHaveBeenCalledTimes(1);
  });

  it("falls back to the local transport when csocketApi is missing", async () => {
    vi.stubGlobal("window", {});
    await expect(getSequenceTransport().saveAction([])).resolves.toBeUndefined();
  });
});

describe("createCsocketSequenceTransport", () => {
  it("saveAction accepts success with missing errorCount and rejects errorCount > 0", async () => {
    const ok = createMockCsocketApi({ success: true, data: [{ actionId: 1 }] });
    await expect(createCsocketSequenceTransport(ok).saveAction([])).resolves.toBeUndefined();

    const withErrors = createMockCsocketApi({
      success: true,
      data: [{ actionId: 1, errorCount: 2, errorCode: [1, 2] }],
    });
    await expect(createCsocketSequenceTransport(withErrors).saveAction([])).rejects.toThrow(
      /errorCount|errorCode/i,
    );
  });

  it("checks every reply in the array the main process returns", async () => {
    const api = createMockCsocketApi([{ success: true, data: [] }]);
    api.actionGo.mockResolvedValueOnce([
      { success: true, data: [] },
      { success: false, code: 9, message: "release failed" },
    ]);
    const transport = createCsocketSequenceTransport(api);
    await expect(transport.saveAction([])).resolves.toBeUndefined();
    await expect(
      transport.syncCall({
        actionId: 1,
        startTimestamp: 0,
        speedScale: 1,
        trajectoryMode: true,
        loopCount: 1,
        deviceId: [1],
        runDirection: 1,
      }),
    ).rejects.toThrow("release failed");
  });

  it("throws for CsocketResult { ok: false } and success: false", async () => {
    const failedWrap = createMockCsocketApi({
      ok: false,
      code: "E",
      message: "csocket actionDataSave failed",
    });
    await expect(createCsocketSequenceTransport(failedWrap).saveAction([])).rejects.toThrow(
      /actionDataSave|csocket/i,
    );

    const failedAck = createMockCsocketApi({ success: false, message: "actionDataSave success=false" });
    await expect(createCsocketSequenceTransport(failedAck).saveAction([])).rejects.toThrow(
      /success|actionDataSave/i,
    );
  });

  it("maps sync and stop onto actionGo/actionStop with trajectoryMode", async () => {
    const api = createMockCsocketApi({ success: true, data: [{ actionId: 9 }] });
    const transport = createCsocketSequenceTransport(api);
    const prepareDevices = [
      { deviceId: 7, velocityH: 120, accelerationH: 150, velocityP: 0, accelerationP: 0, velocityY: 0, accelerationY: 0 },
    ];
    await transport.syncCall({
      actionId: 9,
      startTimestamp: 99,
      speedScale: 1.5,
      trajectoryMode: true,
      loopCount: 0,
      deviceId: [7, 8],
      runDirection: 1,
      selectedCurveTimeMs: 4000,
      prepareTimeMs: 1633,
      prepareDevices,
    });
    expect(api.actionGo).toHaveBeenCalled();
    const wireItem = api.actionGo.mock.calls[0]?.[0]?.[0] as Record<string, unknown>;
    expect(wireItem).toEqual({
      actionId: 9,
      runDirection: 1,
      speedScale: 1.5,
      loopCount: 0,
      trajectoryMode: true,
      deviceId: [7, 8],
      selectedCurveTimeMs: 4000,
      prepareTimeMs: 1633,
      prepareDevices,
    });
    await transport.stopAction({ actionId: 9, trajectoryMode: true, deviceId: [7, 8] });
    expect(api.actionStop.mock.calls[0]?.[0]).toEqual([
      { actionId: 9, trajectoryMode: true, deviceId: [7, 8] },
    ]);
  });
});

describe("resolveSequenceSpeedCap", () => {
  it("caps the fader below the motor limit of a fast move", () => {
    const document = documentWithSequence(movingSequence);
    document.setup.controlledObjects = [{ ...fixtureObject(), motionParams: { h: { ...MOTION_DEFAULTS.move } } }];
    const cap = resolveSequenceSpeedCap(document, movingSequence.id, new Map());
    expect(cap.ok).toBe(true);
    expect(cap.maxPercent).toBeGreaterThan(0);
    expect(cap.maxPercent).toBeLessThan(100);
  });

  it("has no cap when nothing moves", () => {
    expect(resolveSequenceSpeedCap(documentWithSequence(validSequence), validSequence.id, new Map())).toEqual({
      ok: true,
      maxPercent: null,
    });
  });

  it("allows only the programmed speed when a moving axis has no max velocity", () => {
    // 没有运动参数的启用轴，算法拿到的虚轴最大速度为 0
    expect(resolveSequenceSpeedCap(documentWithSequence(movingSequence), movingSequence.id, new Map())).toEqual({
      ok: false,
      maxPercent: 100,
      message: expect.stringContaining("H最大速度为0，但原曲线包含运动"),
    });
  });

  it("allows only the programmed speed when the range cannot be computed", () => {
    const document = documentWithSequence(movingSequence);
    document.setup.controlledObjects = [{ ...fixtureObject(), maxAxisVelocity: 0 }];
    expect(resolveSequenceSpeedCap(document, movingSequence.id, new Map())).toEqual({
      ok: false,
      maxPercent: 100,
      message: expect.stringContaining("调速范围计算失败，速度最高 100%"),
    });
  });
});

describe("adjustSequenceSpeed", () => {
  const card = {
    sequenceHandle: { actionId: 9, deviceId: [7, 8], loopCount: 0 },
    trajectoryMode: true,
    reverse: true,
    speedPercent: 100,
  };

  it("sends the new speed of a forced trajectory through actionSpeedScale", async () => {
    const api = { ...createMockCsocketApi({ success: true, data: [] }), actionSpeedScale: vi.fn().mockResolvedValue([{ success: true }]) };
    await adjustSequenceSpeed(card, 80, createCsocketSequenceTransport(api));
    expect(api.actionSpeedScale).toHaveBeenCalledWith([
      {
        actionId: 9,
        trajectoryMode: true,
        prvSpeedScale: 1,
        speedScale: 0.8,
        runDirection: 2,
        loopCount: 0,
        deviceId: [7, 8],
      },
    ]);
  });

  it("sends the previous and new speed of a non-forced action", async () => {
    const api = { ...createMockCsocketApi({ success: true, data: [] }), actionSpeedScale: vi.fn().mockResolvedValue([{ success: true }]) };
    await adjustSequenceSpeed({ ...card, trajectoryMode: false, speedPercent: 60 }, 80, createCsocketSequenceTransport(api));
    expect(api.actionSpeedScale).toHaveBeenCalledWith([
      expect.objectContaining({ trajectoryMode: false, prvSpeedScale: 0.6, speedScale: 0.8 }),
    ]);
  });

  it("reports a speed change the PLC rejects", async () => {
    const api = {
      ...createMockCsocketApi({ success: true, data: [] }),
      actionSpeedScale: vi.fn().mockResolvedValue([{ success: false, code: 3, message: "调速失败" }]),
    };
    await expect(adjustSequenceSpeed(card, 80, createCsocketSequenceTransport(api))).rejects.toThrow("调速失败");
  });
});

describe("createSpeedSender", () => {
  const card = {
    sequenceHandle: { actionId: 9, deviceId: [7], loopCount: 1 },
    trajectoryMode: true,
    speedPercent: 100,
  };

  type SentSpeed = { prvSpeedScale: number; speedScale: number };
  const sentSpeeds = (setSpeed: { mock: { calls: unknown[][] } }) =>
    setSpeed.mock.calls.map((call) => {
      const { prvSpeedScale, speedScale } = call[0] as SentSpeed;
      return { prvSpeedScale, speedScale };
    });

  it("sends one speed at a time per action and only the latest change after the reply", async () => {
    const replies: Array<() => void> = [];
    const setSpeed = vi.fn(
      () => new Promise<void>((resolve) => replies.push(resolve)),
    );
    const transport = { ...createTransport(), setSpeed };
    const send = createSpeedSender(vi.fn(), () => transport);
    send(card, 90);
    send({ ...card, speedPercent: 90 }, 80);
    send({ ...card, speedPercent: 80 }, 70);
    expect(setSpeed).toHaveBeenCalledTimes(1);
    replies.shift()!();
    await vi.waitFor(() => expect(setSpeed).toHaveBeenCalledTimes(2));
    expect(sentSpeeds(setSpeed)).toEqual([
      { prvSpeedScale: 1, speedScale: 0.9 },
      { prvSpeedScale: 0.9, speedScale: 0.7 },
    ]);
    replies.shift()!();
  });

  it("reports a rejected speed change and ignores an unreachable PLC", async () => {
    const onRejected = vi.fn();
    const rejecting = {
      ...createMockCsocketApi({ success: true, data: [] }),
      actionSpeedScale: vi.fn().mockResolvedValue([{ success: false, code: 3, message: "调速失败" }]),
    };
    createSpeedSender(onRejected, () => createCsocketSequenceTransport(rejecting))(card, 80);
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledWith("调速失败：调速失败"));

    const offline = {
      ...createMockCsocketApi({ success: true, data: [] }),
      actionSpeedScale: vi.fn().mockResolvedValue([{ success: false, code: "SEND_FAILED", message: "SEND_FAILED" }]),
    };
    const quiet = vi.fn();
    createSpeedSender(quiet, () => createCsocketSequenceTransport(offline))(card, 80);
    await vi.waitFor(() => expect(offline.actionSpeedScale).toHaveBeenCalled());
    await Promise.resolve();
    expect(quiet).not.toHaveBeenCalled();
  });
});
