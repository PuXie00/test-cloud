import { describe, expect, it } from "vitest";
import {
  ACTION_RUN_STALE_MS,
  ACTION_RUN_STATE,
  addLaunchedCard,
  applyActionRunReports,
  canCloseExecCard,
  canRerunExecCard,
  fallbackActionCardSeed,
  isExecCardAtRest,
  isExecCardInTransition,
  localActiveRuns,
  parseActionRunReports,
  settleSilentCards,
  type ActionRunReport,
} from "./exec-card-run-status";
import type { ExecCard } from "./use-exec-cards";

const card = (overrides: Partial<ExecCard> = {}): ExecCard => ({
  id: "card",
  kind: "sequence",
  name: "开幕升降",
  source: { kind: "fader", slotIndex: 0, itemKey: "ch#item#4" },
  durationMs: null,
  elapsedMs: 0,
  speedPercent: 100,
  status: "running",
  startedAt: 0,
  emergencyStopped: false,
  sequenceId: 4,
  sequenceHandle: { actionId: 4, deviceId: [1] },
  ...overrides,
});

const report = (overrides: Partial<ActionRunReport> = {}): ActionRunReport => ({
  actionId: 4,
  state: ACTION_RUN_STATE.running,
  loopCount: 1,
  loopCountSet: 3,
  runTimeMs: 12300,
  ...overrides,
});

const seed = fallbackActionCardSeed;

describe("parseActionRunReports", () => {
  it("只保留回轨迹和运行帧，跳过准备和未定义的状态", () => {
    const reports = parseActionRunReports({
      success: true,
      data: [1, 2, 3, 4].map((state) => ({ actionId: 10 + state, state, runTime: 0 })),
    });
    expect(reports.map(({ actionId, state }) => [actionId, state])).toEqual([[12, 2], [14, 4]]);
  });

  it("reads the running actions of an ok frame", () => {
    expect(
      parseActionRunReports({
        success: true,
        data: [{ actionId: 4, state: 4, loopCount: 2, loopCountSet: 0, runTime: 500 }],
      }),
    ).toEqual([{ actionId: 4, state: 4, loopCount: 2, loopCountSet: 0, runTimeMs: 500 }]);
  });

  it("drops failed frames and items without an actionId or state", () => {
    expect(parseActionRunReports({ success: false, data: [{ actionId: 4, state: 4 }] })).toEqual([]);
    expect(parseActionRunReports({ success: true })).toEqual([]);
    expect(parseActionRunReports({ success: true, data: [{ state: 4 }, null, { actionId: 4 }] })).toEqual([]);
  });
});

describe("applyActionRunReports", () => {
  it("writes the PLC run data onto the matching card and marks it active", () => {
    const next = applyActionRunReports([card()], [report()], 1000, seed);
    expect(next).toHaveLength(1);
    expect(next?.[0]?.plcActive).toBe(true);
    expect(next?.[0]?.run).toEqual({
      state: 4,
      loopCount: 1,
      loopCountSet: 3,
      runTimeMs: 12300,
      reportedAt: 1000,
    });
  });

  it("puts a stopped card back to running when the PLC reports it again", () => {
    const next = applyActionRunReports([card({ status: "stopped" })], [report()], 1000, seed);
    expect(next?.[0]?.status).toBe("running");
  });

  it("puts an ended card back to running when the PLC reports it again", () => {
    const next = applyActionRunReports([card({ status: "completed" })], [report()], 1000, seed);
    expect(next?.[0]?.status).toBe("running");
  });

  it("keeps a stopping card stopping while the PLC still reports it", () => {
    const next = applyActionRunReports(
      [card({ status: "stopping", stopRequestedAt: 900 })],
      [report()],
      1000,
      seed,
    );
    expect(next?.[0]?.status).toBe("stopping");
    expect(next?.[0]?.run?.reportedAt).toBe(1000);
  });

  it("never revives an emergency-stopped card", () => {
    const next = applyActionRunReports(
      [card({ status: "error", emergencyStopped: true })],
      [report()],
      1000,
      seed,
    );
    expect(next?.[0]?.status).toBe("error");
    expect(next?.[0]?.plcActive).toBe(true);
  });

  it("adds a card for a running action that has none", () => {
    const next = applyActionRunReports([card()], [report({ actionId: 9 })], 1000, (actionId) => ({
      name: "追光",
      source: { kind: "fader", slotIndex: 2, itemKey: "ch#item#9" },
      speedPercent: 80,
      sequenceId: actionId,
      sequenceHandle: { actionId, deviceId: [1, 2] },
      totalMs: 60000,
      reverse: true,
    }));
    expect(next).toHaveLength(2);
    expect(next?.[0]).toMatchObject({
      name: "追光",
      status: "running",
      plcActive: true,
      source: { kind: "fader", slotIndex: 2, itemKey: "ch#item#9" },
      speedPercent: 80,
      sequenceId: 9,
      sequenceHandle: { actionId: 9, deviceId: [1, 2] },
      totalMs: 60000,
      reverse: true,
      run: { runTimeMs: 12300, reportedAt: 1000 },
    });
    expect(next?.[1]?.id).toBe("card");
  });
});

describe("addLaunchedCard", () => {
  const seeded = card({
    id: "card-action-4-abc",
    name: "序列4",
    source: { kind: "external" },
    startedAt: 900,
    plcActive: true,
    run: { state: 2, loopCount: 1, loopCountSet: 1, runTimeMs: 0, reportedAt: 950 },
  });
  const launched = card({
    id: "card-launched",
    name: "开幕升降",
    source: { kind: "fader", slotIndex: 3, itemKey: "ch#item#4" },
    speedPercent: 60,
    trajectoryMode: true,
    reverse: true,
    totalMs: 60000,
    startedAt: 1000,
  });

  it("adds the launched card on top when the action has no card yet", () => {
    const other = card({ id: "other", sequenceId: 8, sequenceHandle: { actionId: 8 } });
    expect(addLaunchedCard([other], launched)).toEqual([launched, other]);
  });

  it("keeps a single card when the PLC reported the action before the GO reply", () => {
    const next = addLaunchedCard([seeded], launched);
    expect(next).toHaveLength(1);
    expect(next[0]).toEqual({
      ...launched,
      id: seeded.id,
      startedAt: seeded.startedAt,
      plcActive: true,
      run: seeded.run,
    });
  });

  it("does not merge cards that have no action id", () => {
    const anonymous = card({ id: "a", sequenceId: undefined, sequenceHandle: undefined });
    const another = card({ id: "b", sequenceId: undefined, sequenceHandle: undefined });
    expect(addLaunchedCard([anonymous], another)).toEqual([another, anonymous]);
  });

  it("迟到的 GO 只补齐任务信息，保留停止中、停止请求和最新运行上报", () => {
    const stopping = { ...seeded, status: "stopping" as const, stopRequestedAt: 970 };
    const [merged] = addLaunchedCard([stopping], launched);
    expect(merged).toMatchObject({
      id: seeded.id, source: launched.source, reverse: true, status: "stopping", stopRequestedAt: 970,
      startedAt: seeded.startedAt, run: seeded.run, plcActive: true,
    });
  });

  it("停止未确认时保留停止记录，迟到的 GO 不能使末帧被判为正常完成", () => {
    const task = { ...seeded, stopRequestedAt: 970, run: { ...seeded.run!, state: 4 } };
    const merged = addLaunchedCard([task], launched);
    expect(merged[0]?.stopRequestedAt).toBe(970);
    expect(settleSilentCards(merged, 1000 + ACTION_RUN_STALE_MS)?.[0]?.status).toBe("stopped");
  });

  it("总停和待清理的任务不能被 GO 回执重新激活", () => {
    const stopped = { ...seeded, status: "error" as const, emergencyStopped: true, dismissWhenSettled: true };
    expect(addLaunchedCard([stopped], launched)).toEqual([stopped]);
  });

  it("重新 GO 后上报先到，清除上一轮的停止记录，保留新一轮的上报", () => {
    const previous = { ...seeded, status: "stopped" as const, plcActive: false, stopRequestedAt: 960 };
    const reported = applyActionRunReports([previous], [report({ runTimeMs: 605 })], 980, seed)!;
    const [again] = addLaunchedCard(reported, launched, previous.stopRequestedAt);
    expect(again).toMatchObject({ status: "running", plcActive: true, run: { runTimeMs: 605 } });
    expect(again?.stopRequestedAt).toBeUndefined();
    expect(addLaunchedCard([previous], launched, previous.stopRequestedAt)).toEqual([{ ...launched, id: seeded.id }]);
  });

  it("does not show the previous run's final time on a new reference to the same action", () => {
    const completed = { ...seeded, status: "completed" as const, plcActive: false };
    const [again] = addLaunchedCard([completed], launched);
    expect(again).toEqual({ ...launched, id: completed.id });
  });
});

describe("settleSilentCards", () => {
  const reportedAt = 1000;
  const run = { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 0, reportedAt };
  const silentAt = reportedAt + ACTION_RUN_STALE_MS + 1;

  it("最后一轮接近正向终点且模型静止才能完成", () => {
    const task = card({ run: { ...run, runTimeMs: 1950 }, totalMs: 2000, plcActive: true });
    expect(settleSilentCards([task], silentAt, 0, new Set())).toBeNull();
    const next = settleSilentCards([task], silentAt, 0, new Set([1]));
    expect(next).toHaveLength(1);
    expect(next?.[0]).toMatchObject({ status: "completed", plcActive: false, run: task.run });
  });

  it("末帧没收到也算走完：离终点只剩判静默那段时间的路；低速时按速度比例收紧", () => {
    const status = (runTimeMs: number, overrides: Partial<ExecCard> = {}) =>
      settleSilentCards([card({ run: { ...run, runTimeMs }, totalMs: 20_000, plcActive: true, ...overrides })], silentAt)?.[0]?.status;
    expect(status(19_400)).toBe("completed");
    expect(status(20_040)).toBe("completed");
    expect(status(18_500)).toBe("stopped");
    expect(status(19_400, { speedPercent: 50 })).toBe("stopped");
    expect(status(600, { reverse: true })).toBe("completed");
    expect(status(1_500, { reverse: true })).toBe("stopped");
    // 操作员按过停止的，离终点再近也是中途停止
    expect(status(19_400, { stopRequestedAt: reportedAt })).toBe("stopped");
  });

  it("末尾还有指令、首个位姿不在 0 秒时，按设备真正停下的那一帧判断", () => {
    const status = (runTimeMs: number, overrides: Partial<ExecCard>) =>
      settleSilentCards([card({ run: { ...run, runTimeMs }, totalMs: 20_000, plcActive: true, ...overrides })], silentAt)?.[0]?.status;
    expect(status(16_000, { endMs: 16_000 })).toBe("completed");
    expect(status(14_000, { endMs: 16_000 })).toBe("stopped");
    expect(status(3_000, { endMs: 3_000, reverse: true })).toBe("completed");
    expect(status(5_000, { endMs: 3_000, reverse: true })).toBe("stopped");
  });

  it("只跑一遍的不看上报的第几次；多遍的没跑到最后一遍就是中途停止", () => {
    const status = (loopCount: number, loopCountSet: number) =>
      settleSilentCards([card({ run: { ...run, loopCount, loopCountSet, runTimeMs: 2000 }, totalMs: 2000, plcActive: true })], silentAt)?.[0]?.status;
    expect(status(0, 1)).toBe("completed");
    expect(status(2, 3)).toBe("stopped");
    expect(status(3, 3)).toBe("completed");
  });

  it("到过终点以后上报的位置归零，还是走完；重新运行后不沿用", () => {
    const moving = card({ totalMs: 20_000, plcActive: true });
    const once = { loopCountSet: 1 };
    const atEnd = applyActionRunReports([moving], [report({ ...once, runTimeMs: 19_980 })], 900, seed)!;
    const reset = applyActionRunReports(atEnd, [report({ ...once, runTimeMs: 0 })], reportedAt, seed)!;
    expect(settleSilentCards(reset, silentAt)?.[0]?.status).toBe("completed");

    const again = applyActionRunReports([{ ...reset[0]!, status: "stopped" }], [report({ ...once, runTimeMs: 5_000 })], reportedAt, seed)!;
    expect(settleSilentCards(again, silentAt)?.[0]?.status).toBe("stopped");
    // 反向回：旧卡的终点是这次的起点；回轨迹时先报的 0 也不能算到过终点
    const [back] = addLaunchedCard(atEnd, { ...moving, id: "back", reverse: true, endMs: 0 });
    const entering = applyActionRunReports([back!], [report({ ...once, state: ACTION_RUN_STATE.transition, runTimeMs: 0 })], 950, seed)!;
    const halfway = applyActionRunReports(entering, [report({ ...once, runTimeMs: 9_000 })], reportedAt, seed)!;
    expect(settleSilentCards(halfway, silentAt)?.[0]?.status).toBe("stopped");
  });

  it("单帧的末帧时间和静止只是前提，每个目标轴都要有有效实位且在容差内", () => {
    const task = card({
      singleFrame: true, run: { ...run, runTimeMs: 2000 }, totalMs: 2000, plcActive: true,
      departures: [{
        objectId: 1, departMs: 0, arriveMs: 2000, inPlace: false, controlType: 4, periods: [360, 0, 0],
        from: { v1: 350 }, to: { v1: 10 },
      }],
    });
    const settle = (current: ExecCard, h?: number, modelStatus = 16, live = true) =>
      settleSilentCards([current], silentAt, 0, new Set([1]), () => ({
        live, modelStatus, positions: h === undefined ? {} : { h },
      }))?.[0]?.status;
    expect(settle(task, 370.1)).toBe("completed");
    expect(settle(task, 10.8)).toBe("stopped");
    expect(settle(task, NaN)).toBe("stopped");
    expect(settle(task)).toBe("stopped");
    expect(settle(task, 10, 16, false)).not.toBe("completed");
    expect(settle(task, 10, 17)).not.toBe("completed");
    expect(settle({ ...task, departures: undefined }, 10)).toBe("stopped");
    expect(settle({ ...task, stopRequestedAt: reportedAt }, 10)).toBe("stopped");
    expect(settle({ ...task, singleFrame: false }, 10.8)).toBe("completed");
  });

  it("单帧即使进入末帧的采样余量，也不能略过尚未出发的模型", () => {
    const task = card({
      singleFrame: true, run: { ...run, runTimeMs: 1950 }, totalMs: 2000, plcActive: true,
      departures: [{
        objectId: 1, departMs: 1960, arriveMs: 2000, inPlace: false, controlType: 2, periods: [0, 0, 0],
        from: { v1: 0 }, to: { v1: 2 },
      }],
    });
    const settled = settleSilentCards([task], silentAt, 0, new Set([1]), () => ({
      live: true, modelStatus: 16, positions: { h: 2 },
    }))?.[0];
    expect(settled?.status).toBe("stopped");
    expect(settled?.arrivalAtStop?.get(1)).toBe("unknown");
  });

  it("单帧包含已在位成员时也要复核，不能漏掉该成员或用 0 补缺失轴", () => {
    const task = card({
      singleFrame: true, run: { ...run, runTimeMs: 2000 }, totalMs: 2000, plcActive: true,
      sequenceHandle: { actionId: 4, deviceId: [1, 2] },
      departures: [
        { objectId: 1, departMs: 0, arriveMs: 2000, inPlace: false, controlType: 2, periods: [0, 0, 0], from: { v1: 0 }, to: { v1: 500 } },
        { objectId: 2, departMs: 100_000, arriveMs: 100_000, inPlace: true, controlType: 2, periods: [0, 0, 0], from: { v1: 0 }, to: { v1: 0 } },
      ],
    });
    const settle = (current: ExecCard, h?: number) =>
      settleSilentCards([current], silentAt, 0, new Set([1, 2]), id => ({
        live: true, modelStatus: 16, positions: id === 1 ? { h: 501 } : h === undefined ? {} : { h },
      }))?.[0]?.status;
    expect(settle(task, -1)).toBe("completed");
    expect(settle(task, 2)).toBe("stopped");
    expect(settle(task)).toBe("stopped");
    expect(settle({ ...task, departures: task.departures!.slice(0, 1) }, 0)).toBe("stopped");
  });

  it("反向终点在零帧，非末轮、半途、停止请求或断联前的上报都保留停点", () => {
    const task = card({ run, totalMs: 2000, reverse: true, plcActive: true });
    expect(settleSilentCards([task], silentAt)?.[0]?.status).toBe("completed");
    expect(settleSilentCards([task], silentAt, reportedAt + 1)?.[0]?.status).toBe("stopped");
    for (const stopped of [
      { ...task, run: { ...run, loopCountSet: 2 } },
      { ...task, run: { ...run, runTimeMs: 1200 } },
      { ...task, stopRequestedAt: reportedAt },
    ]) expect(settleSilentCards([stopped], silentAt)?.[0]?.status).toBe("stopped");
  });

  it("counts an endless loop or a transition that goes silent as stopped, not ended", () => {
    const endless = card({ run: { ...run, loopCountSet: 0 }, plcActive: true });
    const transition = card({ run: { ...run, state: ACTION_RUN_STATE.transition }, plcActive: true });
    expect(settleSilentCards([endless, transition], silentAt)?.map((entry) => entry.status)).toEqual([
      "stopped",
      "stopped",
    ]);
  });

  it("leaves a card alone while the PLC keeps reporting it", () => {
    const stopping = card({ run, plcActive: true, status: "stopping", stopRequestedAt: 0 });
    expect(settleSilentCards([card({ run, plcActive: true }), stopping], reportedAt + ACTION_RUN_STALE_MS)).toBeNull();
  });

  it("leaves a running card the PLC never reported", () => {
    expect(settleSilentCards([card()], reportedAt + 60_000)).toBeNull();
  });

  it("turns a stopping card into stopped only once the PLC goes silent", () => {
    const stopping = card({ run, plcActive: true, status: "stopping", stopRequestedAt: 500 });
    expect(settleSilentCards([stopping], silentAt)?.[0]).toMatchObject({
      status: "stopped",
      plcActive: false,
    });
  });

  it("waits for silence after the stop request when the PLC never reported the card", () => {
    const stopping = card({ status: "stopping", stopRequestedAt: 5000 });
    expect(settleSilentCards([stopping], 5000 + ACTION_RUN_STALE_MS)).toBeNull();
    expect(settleSilentCards([stopping], 5000 + ACTION_RUN_STALE_MS + 1)?.[0]?.status).toBe("stopped");
  });

  it("clears the active flag of an emergency-stopped card without changing its status", () => {
    const errored = card({ run, plcActive: true, status: "error", emergencyStopped: true });
    expect(settleSilentCards([errored], silentAt)?.[0]).toMatchObject({
      status: "error",
      plcActive: false,
    });
  });

  it("removes a card cleared by the all-stop once the PLC goes silent", () => {
    const dismissed = card({ run, plcActive: true, status: "error", emergencyStopped: true, dismissWhenSettled: true });
    expect(settleSilentCards([dismissed], reportedAt + ACTION_RUN_STALE_MS)).toBeNull();
    expect(settleSilentCards([dismissed], silentAt)).toEqual([]);
  });
});

describe("canCloseExecCard", () => {
  it("allows closing only after the action has really stopped", () => {
    expect(canCloseExecCard(card({ status: "running" }))).toBe(false);
    expect(canCloseExecCard(card({ status: "stopping" }))).toBe(false);
    expect(canCloseExecCard(card({ status: "error", emergencyStopped: true, plcActive: true }))).toBe(false);
    expect(canCloseExecCard(card({ status: "stopped" }))).toBe(true);
    expect(canCloseExecCard(card({ status: "error", emergencyStopped: true, plcActive: false }))).toBe(true);
    expect(canCloseExecCard(card({ status: "completed" }))).toBe(true);
  });
});

describe("isExecCardAtRest / canRerunExecCard", () => {
  it("treats stopped and ended cards as at rest", () => {
    expect(isExecCardAtRest(card({ status: "stopped" }))).toBe(true);
    expect(isExecCardAtRest(card({ status: "completed" }))).toBe(true);
    expect(isExecCardAtRest(card({ status: "paused" }))).toBe(false);
    expect(isExecCardAtRest(card({ status: "stopping" }))).toBe(false);
  });

  it("allows continue / reverse-back only once the PLC is silent and nothing was emergency-stopped", () => {
    expect(canRerunExecCard(card({ status: "stopped" }))).toBe(true);
    expect(canRerunExecCard(card({ status: "completed" }))).toBe(true);
    expect(canRerunExecCard(card({ status: "stopped", plcActive: true }))).toBe(false);
    expect(canRerunExecCard(card({ status: "running" }))).toBe(false);
    expect(canRerunExecCard(card({ status: "stopping" }))).toBe(false);
    expect(canRerunExecCard(card({ status: "error", emergencyStopped: true }))).toBe(false);
  });
});

describe("isExecCardInTransition", () => {
  it("is true only while a running card reports the transition state", () => {
    const run = { state: ACTION_RUN_STATE.transition, loopCount: 1, loopCountSet: 1, runTimeMs: 0, reportedAt: 0 };
    expect(isExecCardInTransition(card({ run }))).toBe(true);
    expect(isExecCardInTransition(card({ run, status: "stopped" }))).toBe(false);
    expect(isExecCardInTransition(card({ run: { ...run, state: ACTION_RUN_STATE.running } }))).toBe(false);
    expect(isExecCardInTransition(card())).toBe(false);
  });
});

describe("localActiveRuns", () => {
  it("lists this machine's running, paused and stopping cards, but not external ones or finished ones", () => {
    expect(
      localActiveRuns([
        card({ name: "开场", status: "running" }),
        card({ name: "暂停的", status: "paused", source: { kind: "program" } }),
        card({ name: "减速中", status: "stopping" }),
        card({ name: "外部的", status: "running", source: { kind: "external" } }),
        card({ name: "停在半路", status: "stopped" }),
        card({ name: "已结束", status: "completed" }),
        card({ name: "出错", status: "error" }),
      ]),
    ).toEqual({ running: ["开场", "暂停的"], stopping: ["减速中"] });
  });

  it("is empty when nothing local is running", () => {
    expect(localActiveRuns([])).toEqual({ running: [], stopping: [] });
    expect(localActiveRuns([card({ source: { kind: "external" } })])).toEqual({ running: [], stopping: [] });
  });
});
