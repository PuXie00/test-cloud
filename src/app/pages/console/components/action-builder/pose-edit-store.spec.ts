import { describe, expect, it, vi } from "vitest";
import {
  createPoseEditStore, EMPTY_POSE_EDIT, followersFor, forgetUndone, opsLabel, rememberEdit, repeatableOps,
  type BatchOp, type DoneOp, type EditedBatch,
} from "./pose-edit-store";

const batch = (...blockIds: string[]): EditedBatch => ({ sequenceId: 1, objectIds: blockIds.map((_, i) => i + 1), blockIds });
const lift = (amount: number): BatchOp => ({
  label: "", sum: { id: "lift", amount, label: (total) => `${total > 0 ? "↑" : "↓"}${Math.abs(total)}` },
  run: (sequence) => ({ ok: true, sequence, clamped: [] }),
});
const order: BatchOp = { label: "中间往两边", least: 3, run: (sequence) => ({ ok: true, sequence, clamped: [] }) };
const done = (op: BatchOp, before: DoneOp["before"] = []): DoneOp => ({ ...op, before });
const after = (...edits: [EditedBatch, DoneOp?][]) =>
  edits.reduce((state, [item, op]) => ({ ...state, ...rememberEdit(state, item, op) }), EMPTY_POSE_EDIT);

describe("照样再改", () => {
  it("同一批上接着改就接着记，换了一批重新记；写成一句时合并加减", () => {
    const state = after([batch("a", "b", "c"), done(lift(100))], [batch("c", "b", "a"), done(lift(100))], [batch("a", "b", "c"), done(order)]);
    expect(opsLabel(state.recent!.ops)).toBe("↑200、中间往两边");
    expect(opsLabel(after([batch("a"), done(lift(100))], [batch("d"), done(lift(-50))]).recent!.ops)).toBe("↓50");
    expect(opsLabel([lift(100), order, lift(-100)])).toBe("↑100、中间往两边、↓100");
    expect(opsLabel([lift(100), lift(-100)])).toBe("");
  });

  it("换到没改过的一批才提；同一批里的几台、改过的不提；几台不够做的不列", () => {
    const state = after([batch("z"), done(lift(5))], [batch("a", "b", "c"), done(lift(100))], [batch("a", "b", "c"), done(order)]);
    expect(opsLabel(repeatableOps(state, ["d", "e", "f"], 3))).toBe("↑100、中间往两边");
    expect(opsLabel(repeatableOps(state, ["d", "e"], 2))).toBe("↑100");
    expect(repeatableOps(state, ["a"], 1)).toEqual([]);
    expect(repeatableOps(state, ["z"], 1)).toEqual([]);
    expect(repeatableOps({ ...state, recent: { ...state.recent!, repeated: ["d|e"] } }, ["e", "d"], 2)).toEqual([]);
    expect(repeatableOps(after([batch("a"), done({ ...order, least: "never" })]), ["d"], 9)).toEqual([]);
  });

  it("撤销到哪一步之前，那一处和后面的都不算", () => {
    const first: DoneOp["before"] = [];
    const second: DoneOp["before"] = [];
    const { recent } = after([batch("a"), done(lift(100), first)], [batch("a"), done(lift(20), second)]);
    expect(opsLabel(forgetUndone(recent, second)!.ops)).toBe("↑100");
    expect(forgetUndone(recent, first)).toBeNull();
    expect(forgetUndone(recent, [])).toBe(recent);
    expect(forgetUndone(null, first)).toBeNull();
  });
});

describe("状态", () => {
  it("没变时不通知", () => {
    const store = createPoseEditStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.set({ followers: false });
    expect(listener).not.toHaveBeenCalled();
    store.set({ followers: true });
    expect(listener).toHaveBeenCalledOnce();
    stop();
    store.set({ followers: false });
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe("后面跟着挪带上谁", () => {
  const pose = (id: string, objectId: number, atMs: number) => ({ id, kind: "pose" as const, objectId, atMs, pose: { v1: 0 } });
  const blocks = [pose("a1", 1, 1000), pose("a2", 2, 1000), pose("b1", 1, 9000), pose("b2", 2, 9000), pose("c2", 2, 20000)];

  it("关着谁也不带；整个时刻带上所有模型，其中几台只带自己后面的", () => {
    expect(followersFor({ followers: false, focusIds: null }, { blocks }, ["a1", "a2"])).toBe("none");
    expect(followersFor({ followers: true, focusIds: null }, { blocks }, ["a1", "a2"])).toBe("all");
    expect(followersFor({ followers: true, focusIds: null }, { blocks }, ["a1"])).toBe("own");
  });

  it("点格子选的一组，哪怕这个时刻只有它，也只带这组后面的；动作里只有这一组时就是全部", () => {
    expect(followersFor({ followers: true, focusIds: [2] }, { blocks }, ["c2"])).toBe("own");
    expect(followersFor({ followers: true, focusIds: null }, { blocks }, ["c2"])).toBe("all");
    expect(followersFor({ followers: true, focusIds: [1, 2] }, { blocks }, ["a1", "a2"])).toBe("all");
  });
});
