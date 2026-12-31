// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import {
  createChannelTransitionDraft, createPairTransitionDraft, type ChannelTransitionDraft,
} from "../channel-transition-draft";
import { retimeSegmentCurves } from "../sequence-ops";
import type { ControlledObject } from "../timeline/timeline-data";
import { ChannelTransitionProperties } from "./channel-transition-properties";
import { uniformDurationWrites } from "./segment-retime";

const { builderState } = vi.hoisted(() => ({ builderState: { current: {} as Record<string, unknown> } }));
vi.mock("../use-action-builder", () => ({ useActionBuilder: () => builderState.current }));

afterEach(cleanup);
beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    setPointerCapture: { configurable: true, value: vi.fn() },
    hasPointerCapture: { configurable: true, value: vi.fn(() => true) },
    releasePointerCapture: { configurable: true, value: vi.fn() },
  });
});

/** 点一下读数进入键入，回车提交 */
const typeValue = (label: string, text: string) => {
  const readout = screen.getByLabelText(label);
  fireEvent.pointerDown(readout, { pointerId: 1, button: 0, clientX: 100 });
  fireEvent.pointerUp(readout, { pointerId: 1, button: 0, clientX: 100 });
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
};

const names: Record<number, string> = { 7: "主吊杆", 8: "侧吊杆", 9: "转台", 10: "车台" };
const objectOf = (id: number): ControlledObject => ({
  id, name: names[id] ?? String(id), currentPosition: 0, unit: "mm", axisLabel: "V1", enabled: true,
  enabledAxes: ["v1"], maxSpeedByAxis: { v1: 200 }, minAccelTimeByAxis: { v1: 1 },
  defaultSpeedByAxis: { v1: 10 }, defaultAccelByAxis: { v1: 10 },
});
// 每台停在一个位置，写两个位姿：只有一个就是单帧，单帧前面没有过渡
const action = (id: number, poses: Record<number, KeyframePose>, times = [0, 1000]): ActionSequenceConfig => ({
  id, name: `动作 ${id}`, trajectoryMode: true, segments: [],
  blocks: Object.entries(poses).flatMap(([key, pose]) =>
    times.map((atMs) => ({ kind: "pose" as const, objectId: Number(key), atMs, pose, id: `${key}@${atMs}` }))),
});

/** 主吊杆走 100、侧吊杆走 20、转台不动、车台只在后一条：主吊杆决定最短时长。 */
const setup = (
  sequence?: (draft: ChannelTransitionDraft) => ActionSequenceConfig,
  target: Record<number, KeyframePose> = { 7: { v1: 100 }, 8: { v1: 20 }, 9: { v1: 50 }, 10: { v1: 5 } },
  getObject = objectOf,
) => {
  const entries = [
    action(1, { 7: { v1: 0 }, 8: { v1: 0 }, 9: { v1: 50 } }),
    action(2, target),
  ].map((source, index) => ({ source, reverse: false, entryId: `entry-${index}` }));
  const channel = createChannelTransitionDraft(
    { programId: "show", chapterId: "ch", channelIndex: 0 },
    { entries, chapter: { id: "ch", name: "序章", type: "chapter" }, saved: [] }, getObject,
  );
  const handlers = {
    handleRetimeSegmentCurves: vi.fn((_writes: readonly unknown[]) => true), handleResetChannelTransition: vi.fn(),
    handleSelectChannelTransition: vi.fn(), handleObjectsFollow: vi.fn(),
  };
  builderState.current = {
    ...handlers, getTimelineObject: getObject, channelTransitionDraft: channel, sequenceIssues: [],
    getLivePose: () => undefined, handleSetPassSpeedMode: vi.fn(), handlePhaseInputModeChange: vi.fn(),
  };
  const shown = sequence?.(channel) ?? channel.intervals[0]!.sequence;
  render(
    <DisplayLengthUnitProvider initialUnit="mm">
      <ChannelTransitionProperties sequence={shown} resolved={resolveActionSequence(shown)} objectId={channel.objectId}
        onReplaceBlock={vi.fn()} onUpdateSegment={vi.fn()} />
    </DisplayLengthUnitProvider>,
  );
  return { channel, ...handlers };
};

describe("通道过渡属性", () => {
  it("后一条是单帧时写无需过渡，不写成同位，也没有时长可改", () => {
    const entries = [action(1, { 7: { v1: 0 } }), action(2, { 7: { v1: 100 } }, [0])]
      .map((source, index) => ({ source, reverse: false, entryId: `entry-${index}` }));
    const channel = createChannelTransitionDraft({ programId: "show", chapterId: "ch", channelIndex: 0 },
      { entries, chapter: { id: "ch", name: "序章", type: "chapter" }, saved: [] }, objectOf);
    builderState.current = { getTimelineObject: objectOf, channelTransitionDraft: channel, sequenceIssues: [] };
    const shown = channel.intervals[0]!.sequence;
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <ChannelTransitionProperties sequence={shown} resolved={resolveActionSequence(shown)} objectId={channel.objectId}
          onReplaceBlock={vi.fn()} onUpdateSegment={vi.fn()} />
      </DisplayLengthUnitProvider>,
    );
    expect(screen.getByText("无需过渡")).toBeTruthy();
    expect(screen.queryByLabelText("过渡时长")).toBeNull();
    expect(screen.queryByText(/同位|没有共同控制/)).toBeNull();
  });

  it("时长和参考作用于整段，「最快」取所有模型都能做到的最短时长", () => {
    const { channel, handleRetimeSegmentCurves, handleResetChannelTransition } = setup();
    const { durationMs } = channel.intervals[0]!;
    expect(screen.getByText("过渡 1/1")).toBeTruthy();
    expect(screen.getByLabelText("过渡时长").textContent).toContain((durationMs / 1000).toFixed(1));
    expect(screen.getByRole("button", { name: `默认 ${(durationMs / 1000).toFixed(1)} s`, pressed: true })).toBeTruthy();
    // 上限 200 mm/s、200 mm/s²：主吊杆 100 mm 按 190 mm/s² 加速到顶就减速，约 1.45 s，取到 1.5 s。
    // 侧吊杆 20 mm 自己最快 0.7 s（变速各 0.3 s），等比放慢到 1.5 s，不按上限急起急停
    fireEvent.click(screen.getByRole("button", { name: "最快 1.5 s" }));
    expect(handleRetimeSegmentCurves).toHaveBeenCalledWith([
      expect.objectContaining({ objectId: 7, axis: "v1", durationMs: 1500 }),
      expect.objectContaining({
        objectId: 8, axis: "v1", durationMs: 1500, profile: { kind: "trapezoid", params: { accelMs: 600, decelMs: 600 } },
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^默认/ }));
    expect(handleResetChannelTransition).toHaveBeenCalledOnce();
    // 模型自己的时长不再单独显示，曲线和运动结果保留，首尾只读
    expect(screen.queryByLabelText("时长")).toBeNull();
    expect(screen.getByLabelText("V1 起点").tagName).toBe("SPAN");
    expect(screen.getByLabelText("V1 运动结果")).toBeTruthy();
  });

  it("有在动的模型没绑电机时，整段的「最快」不能点；不动的没绑不影响", () => {
    const motorless = (free: number) => (id: number): ControlledObject =>
      id === free ? { ...objectOf(id), maxSpeedByAxis: {}, motorless: true } : objectOf(id);
    const { handleRetimeSegmentCurves } = setup(undefined, undefined, motorless(8));
    const fastest = screen.getByRole("button", { name: "最快 —" }) as HTMLButtonElement;
    expect(fastest.disabled).toBe(true);
    fireEvent.click(fastest);
    expect(handleRetimeSegmentCurves).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^默认/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /决定最短时长/ })).toBeNull();
    cleanup();
    setup(undefined, undefined, motorless(9));
    expect((screen.getByRole("button", { name: "最快 1.5 s" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("改时长时所有模型一起改", () => {
    const { handleRetimeSegmentCurves } = setup();
    typeValue("过渡时长", "12");
    const writes = handleRetimeSegmentCurves.mock.calls[0]![0] as { objectId: number; durationMs: number }[];
    expect(new Set(writes.map((write) => write.objectId))).toEqual(new Set([7, 8, 9]));
    expect(writes.every((write) => write.durationMs === 12000)).toBe(true);
  });

  it("总览按模型列出行程和峰值，标出瓶颈；点一行看它的曲线", () => {
    const { handleSelectChannelTransition, handleObjectsFollow } = setup();
    const overview = screen.getByRole("region", { name: "模型总览" });
    const main = within(overview).getByRole("button", { name: "看 主吊杆 的曲线，决定最短时长", pressed: true });
    // 沙漏在最右的状态列（代替勾），不占名称列
    expect(main.firstElementChild!.querySelector("svg")).toBeNull();
    expect(main.lastElementChild!.getAttribute("class")).toContain("lucide-hourglass");
    const side = within(overview).getByRole("button", { name: "看 侧吊杆 的曲线" });
    expect(side.textContent).toContain("20 mm");
    expect(side.lastElementChild!.getAttribute("class")).toContain("lucide-check");
    expect(within(overview).getByRole("button", { name: "看 转台 的曲线，首尾同位" }).textContent).toContain("同位");
    expect(within(overview).getByText("车台").parentElement!.textContent).toBe("车台接入按实位");
    fireEvent.click(side);
    expect(handleSelectChannelTransition).toHaveBeenCalledWith(0, 8);
    expect(handleObjectsFollow).toHaveBeenCalledWith([8]);
  });

  it("压到超过上限时对应模型标出需检查", () => {
    setup((channel) => {
      const shown = channel.intervals[0]!.sequence;
      const result = retimeSegmentCurves(shown, uniformDurationWrites(resolveActionSequence(shown).segments, objectOf, 500));
      if (!result.ok) throw new Error(result.reason);
      return result.sequence;
    });
    const overview = screen.getByRole("region", { name: "模型总览" });
    expect(within(overview).getByRole("button", { name: /^看 主吊杆 的曲线，需检查/ })).toBeTruthy();
  });

  it("首尾同位时时长只读，只提示一次，不高亮没有曲线的模型", () => {
    setup(undefined, { 7: { v1: 0 }, 8: { v1: 0 } });
    expect(screen.getAllByText("首尾同位，不运动")).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "参考时长" })).toBeNull();
    const overview = screen.getByRole("region", { name: "模型总览" });
    expect(within(overview).queryAllByRole("button")).toHaveLength(0);
    expect(within(overview).getByText("主吊杆").className).toContain("text-foreground");
  });

  it("双选两条序列：标题不带序号，「默认」按双选的规划，转台按原角度走", () => {
    const turntable = (id: number): ControlledObject => ({
      ...objectOf(id), controlType: "continuousRotation", rangeByAxis: { v1: { min: 0, max: 360 } },
    });
    const pair = createPairTransitionDraft(action(1, { 9: { v1: 350 } }), action(2, { 9: { v1: 10 } }), turntable);
    builderState.current = {
      handleRetimeSegmentCurves: vi.fn(() => true), handleResetChannelTransition: vi.fn(),
      handleSelectChannelTransition: vi.fn(), handleObjectsFollow: vi.fn(), getTimelineObject: turntable,
      channelTransitionDraft: pair, sequenceIssues: [], getLivePose: () => undefined,
      handleSetPassSpeedMode: vi.fn(), handlePhaseInputModeChange: vi.fn(),
    };
    const shown = pair.intervals[0]!.sequence;
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <ChannelTransitionProperties sequence={shown} resolved={resolveActionSequence(shown)} objectId={pair.objectId}
          onReplaceBlock={vi.fn()} onUpdateSegment={vi.fn()} />
      </DisplayLengthUnitProvider>,
    );
    expect(screen.getByText("过渡")).toBeTruthy();
    expect(screen.queryByText(/^过渡 \d+\/\d+$/)).toBeNull();
    const { durationMs } = pair.intervals[0]!;
    expect(screen.getByRole("button", { name: `默认 ${(durationMs / 1000).toFixed(1)} s`, pressed: true })).toBeTruthy();
  });
});
