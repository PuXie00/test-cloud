// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import { BACK_ROW, BALLS, LEDS, SWINGS } from "./rehearsal-stage.fixture";
import {
  builder, button, cell, changedSince, closeStage, fill, openSequence, openStage, openTab, panel, pickNobody, poseAt, poses, press,
  selectedBlockIds, selection, store, tap, undo,
} from "./rehearsal-stage.harness";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/app/viz3d", () => ({ getViz3DEngine: () => ({}) }));

const ids = (tag: string, objectIds: readonly number[]) => objectIds.map((id) => `${tag}-${id}`).sort();

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  closeStage();
});

describe("工具条", () => {
  it("刚才改的：回到上一批的人和时刻，接着按接着往前退", async () => {
    await openStage({ sequence: "花开" });
    const back = () => button("刚才改的") as HTMLButtonElement;
    expect(back().disabled).toBe(true);
    for (const name of ["球阵 · 花开", "LED屏 · 转身", "飘摆架 · 收拢"]) {
      tap(cell(name));
      press("升降 升高 1");
    }
    expect(selectedBlockIds().sort()).toEqual(ids("s36", SWINGS));
    tap(back());
    expect(selectedBlockIds().sort()).toEqual(ids("s26", LEDS));
    tap(back());
    expect(selectedBlockIds().sort()).toEqual(ids("s16", BALLS));
    expect([...selection().multiSelectedIds].sort()).toEqual(BALLS);
    expect(builder().cursorMs).toBe(17500);
    expect(back().disabled).toBe(true);
  });

  it("看已保存的那版：按住看一眼松开就回来，点一下停在那版；一改内容就回到现在这版", async () => {
    await openStage({ sequence: "花开" });
    const compare = () => button("看已保存的那版") as HTMLButtonElement;
    expect(compare().disabled).toBe(true);
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    expect(compare().disabled).toBe(false);
    const hold = (ms: number) => {
      const at = performance.now();
      const down = new Event("pointerdown", { bubbles: true });
      const up = new Event("pointerup", { bubbles: true });
      Object.defineProperties(down, { timeStamp: { value: at }, button: { value: 0 }, pointerId: { value: 1 } });
      Object.defineProperties(up, { timeStamp: { value: at + ms }, button: { value: 0 }, pointerId: { value: 1 } });
      act(() => void compare().dispatchEvent(down));
      const during = store().get().comparing;
      act(() => void compare().dispatchEvent(up));
      return [during, store().get().comparing];
    };
    expect(hold(800)).toEqual([true, false]);
    expect(hold(80)).toEqual([true, true]);
    press("升降 升高 1");
    expect(store().get().comparing).toBe(false);
  });

  it("⏮ ⏭：选着整组时有的时刻只有其中几台，过了那一下又回到原来那批", async () => {
    await openStage({ sequence: "花开" });
    act(() => selection().replaceSelection([...LEDS, ...SWINGS]));
    act(() => builder().handleCursorChange(500));
    tap(button("下一个关键帧"));
    expect(selectedBlockIds().sort()).toEqual(ids("s10", LEDS));
    expect([...selection().multiSelectedIds].sort()).toEqual(LEDS);
    tap(button("下一个关键帧"));
    expect(selectedBlockIds().sort()).toEqual(ids("s16", SWINGS));
    tap(button("下一个关键帧"));
    expect(selectedBlockIds().sort()).toEqual([...ids("s26", LEDS), ...ids("s26", SWINGS)].sort());
  });

  it("选着就能敲数字，进第一行，回车生效，焦点离开后撤销退的是动作", async () => {
    await openStage({ sequence: "花开" });
    const before = poses();
    tap(cell("球阵后排 · 花开"));
    fireEvent.keyDown(window, { key: "3" });
    const field = document.activeElement as HTMLInputElement;
    expect(field.getAttribute("aria-label")).toBe("升降");
    fireEvent.change(field, { target: { value: "300" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(changedSince(before)).toEqual(ids("s16", BACK_ROW));
    expect(document.activeElement).not.toBe(field);
    // 切到绝对、幅度，进的是那一页的第一行；按键板走的是同一处
    openTab("绝对");
    act(() => resolvePanelEditorCommand("Type", document)?.run());
    const absolute = document.activeElement as HTMLInputElement;
    expect(absolute.getAttribute("aria-label")).toBe("升降");
    fireEvent.change(absolute, { target: { value: "3000" } });
    fireEvent.keyDown(absolute, { key: "Enter" });
    expect(BACK_ROW.map((id) => poseAt("s16", id).pose.v1)).toEqual(BACK_ROW.map(() => 3000));
    undo();
    openTab("幅度");
    fireEvent.keyDown(window, { key: "5" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("高低差");
    // 没选着位姿时数字不管
    pickNobody();
    fireEvent.keyDown(window, { key: "3" });
    expect(document.activeElement).not.toBeInstanceOf(HTMLInputElement);
  });
});

describe("照样改", () => {
  it("换一条动作也能照样改；撤销掉的不再列；几台不够的不列", async () => {
    await openStage({ sequence: "花开" });
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    press("从后往前");
    tap(cell("LED屏 · 转身"));
    expect(screen.getByTitle("这里也照样改：↑100、从后往前")).toBeTruthy();
    undo();
    expect(screen.getByTitle("这里也照样改：↑100")).toBeTruthy();
    openSequence("浪起");
    tap(cell("飘摆架 · 8.0 s"));
    press(/照样改/);
    expect(SWINGS.map((id) => poseAt("p8", id).pose.v1)).toEqual([2500, 2500, 2500, 2500]);
    expect(panel().queryByRole("button", { name: /照样改/ })).toBeNull();
  });

  it("只选其中几台、或刚改过的一批不提", async () => {
    await openStage({ sequence: "花开" });
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    tap(cell("球阵后排 · 花开"));
    expect(panel().queryByRole("button", { name: /照样改/ })).toBeNull();
  });
});

describe("改不成、停在头上才提示", () => {
  it("超出行程停在头上，写是哪几台；排不下时说原因，动作不变", async () => {
    await openStage({ sequence: "花开" });
    tap(cell("球阵 · 花开"));
    fill("升降", 9000);
    expect(BALLS.every((id) => poseAt("s16", id).pose.v1 === 0)).toBe(true);
    expect(toast.warning).toHaveBeenLastCalledWith("球-01、球-02、球-03 等 24 台 行程不够，停在行程头上", expect.anything());
    undo();
    const before = poses();
    fill("每批隔多久", 9);
    expect(changedSince(before)).toEqual([]);
    expect(toast.warning).toHaveBeenLastCalledWith("会越过它前一个或后一个动作，没有改", expect.anything());
  });

  it("改成了不提示", async () => {
    await openStage({ sequence: "花开" });
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    press("中间往两边");
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });
});

describe("升降方向相反的混在一起", () => {
  it("加减、拉平、上下翻都按离台高低走", async () => {
    const reversed = BALLS.filter((_, i) => i % 2 === 1);
    await openStage({
      sequence: "花开",
      edit: (document) => {
        for (const object of document.setup.controlledObjects) {
          if (reversed.includes(object.id)) Object.assign(object, { modelRunDirection: 2, position: { ...object.position, y: 1000 } });
        }
      },
    });
    const heightOf = (id: number) => (reversed.includes(id) ? 1000 + poseAt("s16", id).pose.v1! : 7600 - poseAt("s16", id).pose.v1!);
    const before = BALLS.map(heightOf);
    tap(cell("球阵 · 花开"));
    press("升降 升高 100");
    expect(BALLS.map(heightOf)).toEqual(before.map((height) => height + 100));
    tap(panel().getByRole("tab", { name: "前" }));
    press("拉平");
    const flat = BALLS.map(heightOf);
    expect(Math.max(...flat) - Math.min(...flat)).toBeLessThan(0.2);
  });
});
