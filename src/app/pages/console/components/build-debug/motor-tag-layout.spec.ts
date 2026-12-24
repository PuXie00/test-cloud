import { describe, expect, it } from "vitest";
import { TAG_PRIORITY, layoutMotorTags, type MotorTag, type MotorTagBox } from "./motor-tag-layout";

const AREA = { left: 6, top: 44, width: 788, height: 550 };
const GAP = 9;

const tag = (motorId: string, x: number, from: number, to: number, extra: Partial<MotorTag> = {}): MotorTag => ({
  motorId, objectId: "1", hoist: { x, y: from }, end: { x, y: to }, label: motorId, value: "460",
  priority: TAG_PRIORITY.normal, ...extra,
});
const layout = (tags: MotorTag[]) => layoutMotorTags(tags, AREA, GAP);
const byId = (boxes: MotorTagBox[], id: string) => boxes.find(({ motorId }) => motorId === id);
const centerX = ({ left, width }: MotorTagBox) => left + width / 2;
const overlapping = (boxes: MotorTagBox[]) => boxes.some((a, i) => boxes.slice(i + 1).some((b) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height));

describe("电机牌子的排布", () => {
  it("跟着线头：线往上走挂在线头上面，往下走挂在下面", () => {
    const [up] = layout([tag("3", 300, 400, 250)]);
    expect(up!.top + up!.height).toBe(250 - GAP);
    expect(centerX(up!)).toBeCloseTo(300, 0);
    const [down] = layout([tag("3", 300, 250, 400)]);
    expect(down!.top).toBe(400 + GAP);
  });

  it("线头出了画面，牌子沿着线停在画面边，左右也不出去", () => {
    const [top] = layout([tag("3", 300, 400, -5000, { end: { x: 840, y: -5000 } })]);
    expect(top!.top).toBe(AREA.top);
    // 沿着斜线退回来，不是停在线头的正下方
    expect(centerX(top!)).toBeGreaterThan(300);
    expect(centerX(top!)).toBeLessThan(400);
    const [bottom] = layout([tag("3", 300, 400, 5000)]);
    expect(bottom!.top + bottom!.height).toBe(AREA.top + AREA.height);
    const [left] = layout([tag("3", 0, 400, 300)]);
    expect(left!.left).toBe(AREA.left);
  });

  it("挨得近时上下错开，都写全", () => {
    const boxes = layout([tag("1", 300, 400, 250), tag("2", 320, 400, 252)]);
    expect(boxes.map(({ showValue }) => showValue)).toEqual([true, true]);
    expect(overlapping(boxes)).toBe(false);
  });

  it("普通电机挤不下时整个模型只留序号，再挤就都不画；别的模型不受影响", () => {
    const row = (step: number, count: number) =>
      Array.from({ length: count }, (_, i) => tag(String(i + 1), 100 + i * step, 400, 300));
    const labelsOnly = layout(row(30, 20));
    expect(labelsOnly).toHaveLength(20);
    expect(labelsOnly.every(({ showValue }) => !showValue)).toBe(true);
    expect(overlapping(labelsOnly)).toBe(false);

    const crowded = layout([...row(8, 40), tag("99", 700, 200, 150, { objectId: "2" })]);
    expect(crowded.map(({ motorId, showValue }) => [motorId, showValue])).toEqual([["99", true]]);
  });

  it("再挤，报警、选中、在动的也写全，普通的给它们让位", () => {
    const tags = Array.from({ length: 40 }, (_, i) => tag(String(i + 1), 100 + i * 8, 400, 300));
    tags[10] = { ...tags[10]!, priority: TAG_PRIORITY.moving };
    tags[20] = { ...tags[20]!, priority: TAG_PRIORITY.selected };
    tags[21] = { ...tags[21]!, priority: TAG_PRIORITY.alarm };
    const boxes = layout(tags);
    expect(boxes.map(({ motorId }) => motorId)).toEqual(["22", "21", "11"]);
    expect(boxes.every(({ showValue }) => showValue)).toBe(true);
    expect(overlapping(boxes)).toBe(false);
    // 报警的先排，占住自己的线头
    expect(byId(boxes, "22")!.top + byId(boxes, "22")!.height).toBe(300 - GAP);
  });

  it("报警的实在没有空位也要画出来", () => {
    const tags = Array.from({ length: 60 }, (_, i) => tag(String(i + 1), 400, 400, 300, { priority: TAG_PRIORITY.alarm }));
    expect(layout(tags)).toHaveLength(60);
  });

  it("没有位置值的牌子只有序号，汉字按整字宽算", () => {
    const [box] = layout([tag("3", 300, 400, 250, { label: "吊3", value: null })]);
    expect(box).toMatchObject({ showValue: false, width: box!.labelWidth });
    expect(box!.width).toBeGreaterThanOrEqual(12 + 12 + 7);
  });
});
