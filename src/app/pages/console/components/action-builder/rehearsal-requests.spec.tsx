// @vitest-environment jsdom
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveRatesOf } from "@/app/project/action-sequence/single-frame";
import { BACK_ROW, BALLS, bloomLength, columnOf, LEDS, rowOf, SWINGS, TURNS } from "./rehearsal-stage.fixture";
import {
  builder, button, cell, changedSince, closeStage, dragBy, dragOnMap, fill, groupLabel, map, moment, openSequence, openStage,
  openTab, panel, pickNobody, poseAt, poses, press, selectedBlockIds, selection, tap, tapOnMap, timeline, undo,
  type PoseLook,
} from "./rehearsal-stage.harness";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/app/viz3d", () => ({ getViz3DEngine: () => ({}) }));

const ids = (tag: string, objectIds: readonly number[]) => objectIds.map((id) => `${tag}-${id}`).sort();
const balls = (test: (id: number) => boolean) => BALLS.filter(test);
/** 从观众席看的左右：屏幕最左一列是第 5 列 */
const fromLeft = (id: number) => 5 - columnOf(id);

let before: Map<string, PoseLook>;
const open = async (sequence = "花开") => {
  await openStage({ sequence });
  before = poses();
};
/** 只有这些变了；每一项升高 up 毫米（往上为正） */
const expectLifted = (blockIds: string[], up: number) => {
  expect(changedSince(before)).toEqual([...blockIds].sort());
  for (const id of blockIds) expect(poses().get(id)!.v1).toBeCloseTo(before.get(id)!.v1! - up, 1);
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  closeStage();
});

describe("高低、角度", () => {
  it("花开时后排球再高 300；转身的时候也一样；撤销复原", async () => {
    await open();
    tap(cell("球阵后排 · 花开"));
    expect(selectedBlockIds().sort()).toEqual(ids("s16", BACK_ROW));
    expect(builder().cursorMs).toBe(17500);
    expect(panel().getByText("球阵后排 6 台")).toBeTruthy();
    expect(panel().getByText("花开 17.5 s")).toBeTruthy();
    fill("升降", 300);
    expectLifted(ids("s16", BACK_ROW), 300);
    tap(cell("球阵后排 · 转身"));
    press(/照样改.*↑300/);
    expectLifted([...ids("s16", BACK_ROW), ...ids("s26", BACK_ROW)], 300);
    undo();
    undo();
    expect(changedSince(before)).toEqual([]);
  });

  it("灯屏全程低 200", async () => {
    await open();
    tap(groupLabel("LED屏"));
    tap(button("全程"));
    expect(panel().getByText("全程")).toBeTruthy();
    fill("升降", -200);
    expectLifted(["s0", "s10", "s26", "s36"].flatMap((tag) => ids(tag, LEDS)), -200);
  });

  it("灯屏和飘摆架转身时一起高 300", async () => {
    await open();
    tap(cell("LED屏 · 转身"));
    tap(cell("飘摆架 · 转身"), { ctrlKey: true });
    fill("升降", 300);
    expectLifted([...ids("s26", LEDS), ...ids("s26", SWINGS)], 300);
  });

  it("花开时都高 300，转台不动；转台转 10° 也不带升降", async () => {
    await open();
    tap(moment("花开"));
    fill(`升降 ${BALLS.length + SWINGS.length} 台`, 300);
    expectLifted([...ids("s16", BALLS), ...ids("s16", SWINGS)], 300);
    fill("旋转 2 台", 10);
    expect(TURNS.map((id) => poseAt("s16", id).pose.v1)).toEqual([160, 160]);
    expect(changedSince(before)).toHaveLength(BALLS.length + SWINGS.length + TURNS.length);
  });

  it("球阵拉平到 3 米；高低差小一半", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    openTab("绝对");
    fill("升降", 3000);
    expect(BALLS.every((id) => poseAt("s16", id).pose.v1 === 3000)).toBe(true);
    undo();
    openTab("幅度");
    press("高低差 50%");
    const mean = BALLS.reduce((sum, id) => sum + bloomLength(id), 0) / BALLS.length;
    for (const id of BALLS) expect(poseAt("s16", id).pose.v1).toBeCloseTo(mean + (bloomLength(id) - mean) / 2, 0);
    expect(changedSince(before)).toEqual(ids("s16", BALLS));
  });

  it("飘摆架摆动小一半；球阵摆回开场的样子", async () => {
    await open();
    tap(cell("飘摆架 · 花开"));
    openTab("幅度");
    press("摆动 X 50%");
    expect(SWINGS.map((id) => poseAt("s16", id).pose.v2)).toEqual([5, -5, 5, -5]);
    tap(cell("球阵 · 花开"));
    openTab("造型");
    press("照着 开场造型 造型");
    expect(BALLS.every((id) => poseAt("s16", id).pose.v1 === 3200 - rowOf(id) * 300)).toBe(true);
    expect(BALLS.map((id) => poseAt("s16", id).atMs)).toEqual(BALLS.map((id) => 16000 + rowOf(id) * 500));
  });
});

describe("挑谁", () => {
  it("左边两列低 400：从一个列头拖到下一个；刚才那两列再高 100", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    dragOnMap(map.column(0), [38, 7], [80, 7]);
    const two = balls((id) => fromLeft(id) < 2);
    expect(selection().multiSelectedIds.slice().sort()).toEqual(two);
    fill("升降", -400);
    expectLifted(ids("s16", two), -400);
    tap(cell("飘摆架 · 转身"));
    tap(button("刚才改的"));
    expect(selectedBlockIds().sort()).toEqual(ids("s16", two));
    press("升降 升高 100");
    expectLifted(ids("s16", two), -300);
  });

  it("第三列低 300；左右两边各两列一起低 400", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    dragOnMap(map.column(2), [126, 7], [126, 7]);
    fill("升降", -300);
    expectLifted(ids("s16", balls((id) => fromLeft(id) === 2)), -300);
    undo();
    dragOnMap(map.column(0), [38, 7], [80, 7]);
    press("左右对称的也选上");
    fill("升降", -400);
    expectLifted(ids("s16", balls((id) => fromLeft(id) < 2 || fromLeft(id) > 3)), -400);
  });

  it("最外一圈低 200：按住 Ctrl 框掉中间", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    dragOnMap(null, [62, 50], [235, 115], { ctrlKey: true });
    const outer = balls((id) => [0, 5].includes(columnOf(id)) || [0, 3].includes(rowOf(id)));
    expect(map.on().sort()).toEqual(outer);
    fill("升降", -200);
    expectLifted(ids("s16", outer), -200);
  });

  it("灯屏隔一块高 500；球隔一列高 400，再按换成隔一排、棋盘格", async () => {
    await open();
    tap(cell("LED屏 · 转身"));
    press("隔一个");
    fill("升降", 500);
    expectLifted(ids("s26", [LEDS[3]!, LEDS[1]!]), 500);
    undo();
    tap(cell("球阵 · 花开"));
    press("隔一个");
    expect(map.on().sort()).toEqual(balls((id) => fromLeft(id) % 2 === 0));
    press("隔一个");
    expect(map.on().sort()).toEqual(balls((id) => rowOf(id) % 2 === 1));
    press("隔一个");
    expect(map.on()).toHaveLength(12);
    press("换成其余的");
    expect(map.on()).toHaveLength(12);
    expect(selection().multiSelectedIds).toHaveLength(12);
  });
});

describe("造型", () => {
  const profile = (axis: (id: number) => number, count: number) =>
    Array.from({ length: count }, (_, i) => before.get(`s16-${balls((id) => axis(id) === i)[0]}`)!.v1! - poseAt("s16", balls((id) => axis(id) === i)[0]!).pose.v1!);

  it("中间拱起来两边不动；左高右低；从前到后一排比一排高", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    openTab("前");
    dragOnMap(map.shape("middle"), [140, 60], [140, 40]);
    const arch = profile(fromLeft, 6);
    expect([arch[0], arch[5]]).toEqual([0, 0]);
    expect(arch[2]).toBeGreaterThan(300);
    expect(arch[2]).toBe(arch[3]);
    undo();
    dragOnMap(map.shape("start"), [22, 60], [22, 40]);
    const slope = profile(fromLeft, 6);
    expect(slope).toEqual([...slope].sort((a, b) => b - a));
    expect([slope[5], slope[0]! > 300]).toEqual([0, true]);
    undo();
    openTab("侧");
    dragOnMap(map.shape("start"), [22, 60], [22, 40]);
    const rows = profile(rowOf, 4);
    expect(rows).toEqual([...rows].sort((a, b) => a - b));
    expect(rows[0]).toBe(0);
  });

  it("拖的时候不写进动作，中断了就不改", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    openTab("前");
    fireEvent.pointerDown(map.shape("middle"), { clientX: 140, clientY: 60, button: 0 });
    fireEvent.pointerMove(window, { clientX: 140, clientY: 20 });
    expect(changedSince(before)).toEqual([]);
    fireEvent.pointerCancel(window);
    expect(changedSince(before)).toEqual([]);
    expect(builder().canUndoEdit).toBe(false);
  });

  it("走到七成；右边照着左边来", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    openTab("幅度");
    press("离前一下 70%");
    for (const id of BALLS) {
      const from = before.get(`s8-${id}`)!.v1!;
      expect(poseAt("s16", id).pose.v1).toBeCloseTo(from + (bloomLength(id) - from) * 0.7, 0);
    }
    undo();
    const left = balls((id) => fromLeft(id) === 0);
    dragOnMap(map.column(0), [38, 7], [38, 7]);
    fill("升降", 250);
    tap(cell("球阵 · 花开"));
    openTab("前");
    press("右边照左边");
    expectLifted([...ids("s16", left), ...ids("s16", balls((id) => fromLeft(id) === 5))], 250);
  });

  it("飘摆架右边照左边：左右方向的倾角反过来", async () => {
    await open();
    tap(cell("飘摆架 · 花开"));
    // 01、02 是前面一对，02 在左
    const [right, left] = [SWINGS[0]!, SWINGS[1]!];
    tapOnMap(left);
    fill("摆动 X", 4);
    expect(changedSince(before)).toEqual(ids("s16", [left]));
    tap(cell("飘摆架 · 花开"));
    openTab("前");
    press("右边照左边");
    expect([poseAt("s16", left).pose.v2, poseAt("s16", right).pose.v2]).toEqual([-6, 6]);
  });
});

describe("谁先到", () => {
  const timesBy = (axis: (id: number) => number, count: number) =>
    Array.from({ length: count }, (_, i) => new Set(balls((id) => axis(id) === i).map((id) => poseAt("s16", id).atMs))).map((set) => [...set].join());

  it("从中间往两边；反过来从后排先到；第一批的时刻和总共错开多久不变，后面的不动", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    expect(button("从前往后").getAttribute("aria-pressed")).toBe("true");
    press("中间往两边");
    expect(timesBy(fromLeft, 6)).toEqual(["17500", "16800", "16000", "16000", "16800", "17500"]);
    expect(button("中间往两边").getAttribute("aria-pressed")).toBe("true");
    undo();
    press("从后往前");
    expect(timesBy(rowOf, 4)).toEqual(["17500", "17000", "16500", "16000"]);
    expect(changedSince(before).every((id) => id.startsWith("s16-"))).toBe(true);
    expect(poseAt("s26", BALLS[0]!).atMs).toBe(26000);
  });

  it("从左边那台往外散：点往外散，再把圆心拖过去；打乱一点", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    press("从一点往外散");
    const target = map.dot(balls((id) => fromLeft(id) === 0 && rowOf(id) === 0)[0]!).querySelector("circle")!;
    dragOnMap(map.order(), [147, 82], [Number(target.getAttribute("cx")), Number(target.getAttribute("cy"))]);
    const first = BALLS.filter((id) => poseAt("s16", id).atMs === 16000);
    expect(first).toEqual(balls((id) => fromLeft(id) === 0 && rowOf(id) === 0));
    press("打乱");
    expect(new Set(BALLS.map((id) => poseAt("s16", id).atMs)).size).toBeGreaterThan(6);
    expect(Math.max(...BALLS.map((id) => poseAt("s16", id).atMs))).toBe(17500);
  });

  it("改了高度和先后，转身也照样改，算一步", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    press("升降 升高 100");
    press("中间往两边");
    const bloomed = poses();
    tap(cell("球阵 · 转身"));
    press(/照样改.*↑200、中间往两边/);
    expect(changedSince(bloomed)).toEqual(ids("s26", BALLS));
    expect(poseAt("s26", BALLS[2]!)).toMatchObject({ atMs: 26000, pose: { v1: 3700 } });
    expect(panel().queryByRole("button", { name: /照样改/ })).toBeNull();
    undo();
    expect(changedSince(bloomed)).toEqual([]);
  });
});

describe("时间、加减", () => {
  it("花开整体晚 2 秒：在标尺上拖一下", async () => {
    await open();
    dragBy(moment("花开"), 2);
    expect(changedSince(before)).toEqual([...ids("s16", BALLS), ...ids("s16", SWINGS), ...ids("s16", TURNS)].sort());
    expect([poseAt("s16", BALLS[0]!).atMs, poseAt("s16", BACK_ROW[0]!).atMs]).toEqual([18000, 19500]);
    undo();
    expect(changedSince(before)).toEqual([]);
  });

  it("花开停久 2 秒，后面顺延，标记跟着；只拖一组就只带这组后面的", async () => {
    await open();
    tap(button("后面跟着挪"));
    dragBy(moment("花开"), 2);
    expect(poseAt("s36", LEDS[0]!).atMs).toBe(38000);
    expect(poseAt("s10", LEDS[0]!).atMs).toBe(10000);
    expect(builder().sequence!.markers!.map((marker) => marker.atMs)).toEqual([18000, 28000, 38000]);
    undo();
    tap(cell("飘摆架 · 花开"));
    dragBy(cell("飘摆架 · 花开"), 1);
    expect(changedSince(before)).toEqual(["s16", "s26", "s36"].flatMap((tag) => ids(tag, SWINGS)).sort());
    expect(builder().sequence!.markers!.map((marker) => marker.atMs)).toEqual([16000, 26000, 36000]);
  });

  it("球阵花开时一起到，后面的不动；间隔从 0.5 秒拉到 1 秒", async () => {
    await open();
    tap(cell("球阵 · 花开"));
    press("一起到最晚");
    expect(BALLS.every((id) => poseAt("s16", id).atMs === 17500)).toBe(true);
    expect(changedSince(before).every((id) => id.startsWith("s16-"))).toBe(true);
    undo();
    dragBy(timeline().getByRole("slider", { name: "球阵 错峰拉开或收拢" }), 1.5);
    expect(BACK_ROW.every((id) => poseAt("s16", id).atMs === 19000)).toBe(true);
    undo();
    fill("每批隔多久", 1);
    expect(BACK_ROW.every((id) => poseAt("s16", id).atMs === 19000)).toBe(true);
  });

  it("花开那一下不要飘摆架；灯屏这场不用了", async () => {
    await open();
    tap(cell("飘摆架 · 花开"));
    press("删除");
    expect(poses().size).toBe(before.size - SWINGS.length);
    tap(groupLabel("LED屏"));
    tap(button("全程"));
    press("删除");
    expect(builder().sequence!.blocks.some((block) => "objectId" in block && LEDS.includes(block.objectId))).toBe(false);
  });
});

describe("单帧", () => {
  it("开场造型球阵再高 300，走慢一点", async () => {
    await open("开场造型");
    tap(cell("球阵 · "));
    fill("升降", 300);
    expectLifted(ids("o", BALLS), 300);
    press("速度 80%");
    const speeds = BALLS.map((id) => moveRatesOf(builder().sequence!, id, poseAt("o", id).moveRates).v1!.speed);
    expect(new Set(speeds)).toEqual(new Set([240]));
  });

  it("依次出场：后排晚 2 秒走；球阵一起走；每排间隔从 2 秒到 3 秒", async () => {
    await open("依次出场");
    dragBy(cell("球阵后排 · "), 2);
    expect(changedSince(before)).toEqual(ids("e", BACK_ROW));
    expect(poseAt("e", BACK_ROW[0]!).atMs).toBe(12000);
    undo();
    tap(cell("球阵 · "));
    fill("每批隔多久", 3);
    expect([0, 1, 2, 3].map((row) => poseAt("e", balls((id) => rowOf(id) === row)[0]!).atMs)).toEqual([4000, 7000, 10000, 13000]);
    press("一起走最早");
    expect(BALLS.every((id) => poseAt("e", id).atMs === 4000)).toBe(true);
  });

  it("标尺上一批一个，可以只挑第三排", async () => {
    await open("依次出场");
    tap(moment("8.0 s"));
    expect([...selection().multiSelectedIds].sort()).toEqual(balls((id) => rowOf(id) === 2));
  });
});

describe("预设和引用", () => {
  const arc = () => builder().sequence!.blocks.find((block) => block.id === "arc")!;

  it("弧形整体高 300；浪起时全部高 300", async () => {
    await open("浪起");
    tap(cell("球阵 · 8.0 s"));
    fill("升降", 300);
    expect(arc()).toMatchObject({ params: { baseV1: 3900, amplitude: -1500 } });
    undo();
    pickNobody();
    tap(moment("8.0 s"));
    fill("升降", 300);
    expect(arc()).toMatchObject({ params: { baseV1: 3900 } });
    expect(SWINGS.map((id) => poseAt("p8", id).pose.v1)).toEqual([2300, 2300, 2300, 2300]);
  });

  it("弧形里只有后排高 300：先问，拆开以后人和时刻不变", async () => {
    await open("浪起");
    tap(cell("球阵后排 · 8.0 s"));
    expect(panel().getByText("弧形，24 台共用")).toBeTruthy();
    press("拆开，只改这 6 台");
    expect([...selection().multiSelectedIds].sort()).toEqual(BACK_ROW);
    expect(selectedBlockIds()).toHaveLength(6);
    const exploded = poses();
    fill("升降", 300);
    expect(changedSince(exploded)).toHaveLength(6);
  });

  it("串烧里花开那段晚 2 秒；后排再高 300 只改这一处", async () => {
    await open("串烧");
    dragBy(timeline().getAllByRole("button", { name: "引用 花开" })[0]!, 2);
    expect(builder().sequence!.blocks.find((block) => block.id === "ref")).toMatchObject({ atMs: 22000 });
    undo();
    tap(timeline().getByRole("button", { name: "球阵后排 引用里 37.5 s" }));
    press("拆开，只改这一处");
    expect([...selection().multiSelectedIds].sort()).toEqual(BACK_ROW);
    fill("升降", 300);
    const moved = builder().sequence!.blocks.filter((block) => block.kind === "pose" && block.atMs === 37500);
    expect(moved.map((block) => block.kind === "pose" && block.pose.v1)).toEqual(BACK_ROW.map((id) => bloomLength(id) - 300));
    openSequence("花开");
    expect(poseAt("s16", BACK_ROW[0]!).pose.v1).toBe(bloomLength(BACK_ROW[0]!));
  });

  it("引用里的一下也可以改原动作：打开它，接着选中同一批", async () => {
    await open("串烧");
    tap(timeline().getByRole("button", { name: "球阵后排 引用里 37.5 s" }));
    press("改「花开」，引用处都跟着变");
    expect(builder().sequence!.name).toBe("花开");
    expect(selectedBlockIds().sort()).toEqual(ids("s16", BACK_ROW));
    expect(builder().cursorMs).toBe(17500);
  });
});
