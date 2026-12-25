// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SingleFrameDeparture } from "@/app/project/action-sequence/single-frame";
import { ACTION_RUN_STATE } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { ChannelDepartures } from "./channel-departures";

const feedback = (h: number, modelStatus = 16, live = true) => ({ live, modelStatus, positions: { h } });
const models = new Map<number, ReturnType<typeof feedback>>();
vi.mock("../../../hooks/use-controlled-objects", () => ({
  useOptionalControlledObjects: () => ({ getById: (id: number) => models.get(id) }),
}));

afterEach(cleanup);

/** 景片 0 s 走；三台吊球 40 s 一起走；景片右 100 s；灯架 160 s */
const departures: SingleFrameDeparture[] = [
  { objectId: 11, departMs: 0, arriveMs: 10_000 },
  { objectId: 31, departMs: 40_000, arriveMs: 60_000 },
  { objectId: 32, departMs: 40_000, arriveMs: 60_000 },
  { objectId: 33, departMs: 40_000, arriveMs: 60_000 },
  { objectId: 12, departMs: 100_000, arriveMs: 120_000 },
  { objectId: 21, departMs: 160_000, arriveMs: 180_000 },
].map(row => ({ ...row, controlType: 2, periods: [0, 0, 0], from: { v1: 0 }, to: { v1: 100 }, inPlace: false }));

beforeEach(() => {
  models.clear();
  for (const { objectId } of departures) models.set(objectId, feedback(100));
});

const at = (runTimeMs: number): ExecCard => ({
  id: "f1-task", kind: "sequence", name: "景片就位", source: { kind: "fader", slotIndex: 0, itemKey: "chapter#entry#1" },
  status: "running", emergencyStopped: false, elapsedMs: 0, startedAt: 0, durationMs: null, totalMs: 180_000, speedPercent: 100,
  run: { runTimeMs, state: ACTION_RUN_STATE.running, loopCount: 1, loopCountSet: 1, reportedAt: 1 }, plcActive: true,
  singleFrame: true, departures,
});

const rows = () => screen.getAllByRole("listitem");
const texts = () => rows().map((row) => row.textContent);
const next = () => rows().filter((row) => row.dataset.next).map((row) => row.textContent);

describe("单帧出发表", () => {
  it("同一时刻的合成一批，准备前没有下一批", () => {
    render(<ChannelDepartures departures={departures} />);
    expect(texts()).toEqual(["模型 110:00", "3 台0:40", "模型 121:40", "另 1 批"]);
    expect(next()).toEqual([]);
  });

  it("走完的让位给后面的批次，只高亮最近要走的一批", () => {
    const { rerender } = render(<ChannelDepartures departures={departures} task={at(5000)} />);
    expect(texts()).toEqual(["模型 11运行中", "3 台0:35 后", "模型 121:35 后", "另 1 批"]);
    expect(next()).toEqual(["3 台0:35 后"]);
    rerender(<ChannelDepartures departures={departures} task={at(70_000)} />);
    expect(texts()).toEqual(["3 台已到位", "模型 120:30 后", "模型 211:30 后"]);
    expect(next()).toEqual(["模型 120:30 后"]);
  });

  it("逐台列出时，同一时刻的几台一起高亮", () => {
    render(<ChannelDepartures detail departures={departures} task={at(5000)} />);
    expect(rows()).toHaveLength(6);
    expect(next()).toEqual(["模型 310:35 后", "模型 320:35 后", "模型 330:35 后"]);
  });

  it("同批全部停稳到位才显示到位，缺反馈、运动、离线和偏差各自显示", () => {
    models.set(32, feedback(98));
    const view = () => <ChannelDepartures departures={departures} task={at(70_000)} />;
    const { rerender } = render(view());
    expect(texts()[0]).toBe("3 台未到位");
    models.delete(32);
    rerender(view());
    expect(texts()[0]).toBe("3 台待确认");
    models.set(32, feedback(100, 17));
    rerender(view());
    expect(texts()[0]).toBe("3 台运行中");
    models.set(32, feedback(100, 16, false));
    rerender(view());
    expect(texts()[0]).toBe("3 台异常");
    models.set(32, feedback(99));
    rerender(view());
    expect(texts()[0]).toBe("3 台已到位");
  });

  it("准备时已在位的模型偏离目标不能继续显示已在位，缺准备记录也不能凭时间判到位", () => {
    const planned = [{ ...departures[0]!, inPlace: true, arriveMs: 0, to: { v1: 100, v2: 0 } }];
    const { rerender } = render(<ChannelDepartures departures={planned} task={{ ...at(70_000), departures: planned }} />);
    expect(texts()[0]).toBe("模型 11待确认");
    models.set(11, feedback(97));
    rerender(<ChannelDepartures departures={planned} task={{ ...at(70_000), departures: planned }} />);
    expect(texts()[0]).toBe("模型 11未到位");
    rerender(<ChannelDepartures departures={[{ objectId: 11, departMs: 0 }]} task={{ ...at(70_000), departures: undefined }} />);
    expect(texts()[0]).toBe("模型 11待确认");
  });
});
