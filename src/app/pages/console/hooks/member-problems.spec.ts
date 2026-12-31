import { describe, expect, it } from "vitest";
import {
  absenceNotice, dropsOut, memberProblems, slotAbsence, splitMembers, type MemberProblems,
} from "./member-problems";

const model = (id: number, modelStatus: number | null, live = true) => ({ descriptor: { id, name: `灯架-0${id}` } as never, live, modelStatus });
const motor = (id: number, axisStatus: number, driveAlarmCode: number | null = null) => ({ id, live: true, axisStatus, driveAlarmCode });
const bound = [{ id: 11, controlledObjectId: 1 }, { id: 12, controlledObjectId: 2 }];
const kindOf = (modelStatus: number | null, live = true, motors: ReturnType<typeof motor>[] = []) => {
  const problem = memberProblems([model(1, modelStatus, live)], motors, bound).get(1);
  return problem ? [problem.kind, problem.label, ...(problem.detail ? [problem.detail] : [])] : null;
};

describe("模型现在能不能参加动作", () => {
  it("按状态码区分离线、报错、未耦合和禁用；静止、运动、耦合中不算问题", () => {
    expect([16, 17, 18, 19, 3].map((status) => kindOf(status))).toEqual(Array(5).fill(null));
    expect(kindOf(16, false)).toEqual(["offline", "离线"]);
    expect(kindOf(171)).toEqual(["fault", "报警", "超行程"]);
    expect(kindOf(170)).toEqual(["fault", "报警", "超速解耦"]);
    expect(kindOf(53)).toEqual(["fault", "过载"]);
    expect(kindOf(2)).toEqual(["uncoupled", "未耦合"]);
    expect(kindOf(null)).toEqual(["uncoupled", "未耦合"]);
    expect(kindOf(255)).toEqual(["disabled", "禁用"]);
  });

  it("未耦合是因为自己的电机在报警，算报错；别的模型的电机报警不算", () => {
    expect(kindOf(1, true, [motor(11, 1)])).toEqual(["fault", "电机报警"]);
    expect(kindOf(1, true, [motor(12, 1)])).toEqual(["uncoupled", "未耦合"]);
    // 还耦合着、能动的，电机报警由 PLC 自己处理
    expect(kindOf(16, true, [motor(11, 1)])).toBeNull();
  });
});

const problems: MemberProblems = new Map([
  [2, { kind: "offline", label: "离线" }], [3, { kind: "fault", label: "报警", detail: "超行程" }], [4, { kind: "uncoupled", label: "未耦合" }],
]);

describe("这次带哪几台", () => {
  it("准备前只去掉离线、报错的，未耦合的留着由别处拦下；准备好以后都去掉", () => {
    expect(splitMembers([1, 2, 3, 4], problems, { safeGroup: false }).going).toEqual([1, 4]);
    expect(splitMembers([1, 2, 3, 4], problems, { safeGroup: false, prepared: true }).going).toEqual([1]);
  });

  it("安全组开着少一台就不行，关着一台都带不上才不行", () => {
    expect(splitMembers([1, 2], problems, { safeGroup: true }).blocked).toBe(true);
    expect(splitMembers([1, 2], problems, { safeGroup: false }).blocked).toBe(false);
    expect(splitMembers([2, 3], problems, { safeGroup: false }).blocked).toBe(true);
    expect(splitMembers([1], problems, { safeGroup: true }).blocked).toBe(false);
  });

  it("准备时没带上的不能半路加进来", () => {
    expect(splitMembers([1, 5], problems, { safeGroup: false, joined: [1] })).toEqual({
      going: [1], away: [{ id: 5, label: "未参加" }], blocked: false,
    });
  });
});

describe("推子槽上缺哪几台", () => {
  const ids = (absent: { id: number }[]) => absent.map(({ id }) => id);

  it("准备前、待 GO、运行中、停下后", () => {
    expect(ids(slotAbsence([1, 2, 3, 4], problems, { phase: "idle" }))).toEqual([2, 3]);
    expect(ids(slotAbsence([1, 2, 4, 5], problems, { phase: "ready", members: [1, 2, 4] }))).toEqual([2, 4, 5]);
    const running = { status: "running" as const, sequenceHandle: { actionId: 1, deviceId: [1, 2, 5, 6] }, dropped: new Map([[2, "离线"], [6, "报警"]]) };
    expect(slotAbsence([1, 2, 3, 5, 6, 7], problems, { phase: "running" }, running)).toEqual([
      { id: 2, label: "离线" }, { id: 3, label: "报警", detail: "超行程" }, { id: 6, label: "中途报警" }, { id: 7, label: "未参加" },
    ]);
    // 停下后掉过线的恢复了，继续时可以带上
    expect(ids(slotAbsence([1, 5], problems, { phase: "running" }, { ...running, status: "stopped", dropped: new Map([[5, "离线"]]) }))).toEqual([]);
  });

  it("多帧动作里的断使能指令让模型变成禁用，不算掉队", () => {
    const disabled = { kind: "disabled" as const, label: "禁用" };
    expect([dropsOut(disabled, false), dropsOut(disabled, true), dropsOut(undefined, true)]).toEqual([false, true, false]);
  });
});

it("提示写明是哪台；几台原因不同时写「离线或报错」", () => {
  const name = (id: number) => `灯架-0${id}`;
  expect(absenceNotice([{ id: 3, label: "报警", detail: "超行程" }], name)).toBe("灯架-03 报警（超行程）");
  expect(absenceNotice([{ id: 3, label: "报警", detail: "超行程" }, { id: 4, label: "报警", detail: "超原点" }], name)).toBe("灯架-03 等 2 台报警");
  expect(absenceNotice([{ id: 3, label: "离线" }, { id: 4, label: "报警" }], name)).toBe("灯架-03 等 2 台离线或报错");
});
