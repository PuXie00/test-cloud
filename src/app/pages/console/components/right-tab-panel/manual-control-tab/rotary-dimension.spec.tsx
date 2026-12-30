// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { DIMENSION_KEY_TO_VIRTUAL_AXIS } from "@/app/project/manual-jog";
import type { RotaryApproach } from "@/app/project/rotary-travel";
import { buildManualGoDragEntries } from "../../../3d/manual-go-handles";
import { turnBlockReason, type GoReadyEntry } from "../../../hooks/go-ready";
import { planGo } from "../../../hooks/go-motion";
import type { ControlledObjectSnapshot } from "../../monitor-grid/monitor-data";
import { applyTurnChange, RotaryTurnControl, turnAmountText } from "../../rotary-turn-control";
import { buildDimensionEntries, buildDimensionParticipants, buildTurnEntries, rotaryTurnItems } from "./dimension-edit";
import { manualPanelTarget } from "./manual-panel-target";

afterEach(cleanup);

const table = (id: number, h: number, modelRunDirection: 1 | 2 = 1) => ({
  object: { id, controlType: "continuousRotation" as const, modelRunDirection, motionParams: { h: { minAngle: 0, maxAngle: 360 } } },
  snapshot: {
    descriptor: { id, name: `转台-${id}`, type: "rotator", status: "ready", dimensions: [{ key: "angle", label: "旋转", unit: "°" }], rotaryAxis: "v1" },
    live: true, modelStatus: 16, positions: { h },
  } as unknown as ControlledObjectSnapshot,
});
const participantsOf = (...tables: ReturnType<typeof table>[]) =>
  buildDimensionParticipants(tables.map((item) => item.snapshot), tables.map((item) => item.object));
const armed = (target: number, approach?: RotaryApproach) => new Map([["1", { target: { v1: target }, approach }]]);

describe("手动目标：转动轴", () => {
  it("目标收进 0–360°，不按搭建里的行程截断", () => {
    const [entry] = buildDimensionEntries(participantsOf(table(1, 40)), { mode: "abs", axis: "v1", value: 370 }).entries;
    expect(entry).toMatchObject({ target: { v1: 10 } });
  });

  it("相对加减改的是总转角，从实际位置算起", () => {
    const rel = (value: number, target?: number, approach?: RotaryApproach) => buildDimensionEntries(
      participantsOf(table(1, 40)), { mode: "rel", axis: "v1", value },
      target === undefined ? {} : { 1: { v1: target } }, { 1: approach },
    ).entries[0];
    expect(rel(90)).toMatchObject({ target: { v1: 130 }, approach: { direction: 0 } });
    expect(rel(180, 130)).toMatchObject({ target: { v1: 310 }, approach: { direction: 1 } });
    expect(rel(360, 130)).toMatchObject({ target: { v1: 130 }, approach: { direction: 1, turns: 1 } });
    expect(rel(-360, 130, { direction: 1, turns: 1 })).toMatchObject({ target: { v1: 130 }, approach: { direction: 0 } });
  });

  it("改方向和圈数时目标不动；没设目标的原地转整圈；顺时针按每台换算", () => {
    const participants = participantsOf(table(1, 40), table(2, 140, 2));
    const { entries } = buildTurnEntries(participants, "v1", { way: 1 }, armed(310));
    expect(entries).toMatchObject([
      { objectId: "1", target: { v1: 310 }, approach: { direction: 1 } },
      { objectId: "2", target: { v1: 140 }, approach: { direction: -1 } },
    ]);
    expect(buildTurnEntries(participants, "v1", { moreTurns: 1 }, new Map()).entries[0])
      .toMatchObject({ target: { v1: 40 }, approach: { direction: 0, turns: 1 } });
  });

  it("用时按总转角算；长弧、多圈都能 GO", () => {
    const { snapshot } = table(1, 40);
    const entry = (approach?: RotaryApproach) => ({ objectId: "1", target: { v1: 310 }, current: { v1: 40 }, approach });
    const seconds = (approach?: RotaryApproach) =>
      planGo([entry(approach)], () => ({ axes: { v1: { defaultSpeed: 20, defaultAccel: 20 } }, rotaryAxis: "v1" }), { kind: "default" }).totalSeconds;
    expect(seconds()).toBeCloseTo(5.5);
    expect(seconds({ direction: 1, turns: 2 })).toBeCloseTo(50.5);
    expect(turnBlockReason([entry()], () => snapshot)).toBeNull();
    expect(turnBlockReason([entry({ direction: 1, turns: 2 })], () => snapshot)).toBeNull();
  });
});

describe("3D 环和旋钮调转动轴", () => {
  it("拖过 0°、转过整圈都连续，接着上次的方向和圈数算", () => {
    const participants = participantsOf(table(1, 40));
    const drag = (value: number, target: number, approach?: RotaryApproach) => buildManualGoDragEntries(
      participants, new Map([["1", { objectId: "1", target: { v1: target }, current: { v1: 40 }, approach }]]),
      "v1", [{ objectId: "1", values: { v1: value } }],
    )[0];
    expect(drag(310 + 80, 310)).toMatchObject({ target: { v1: 30 }, approach: { direction: 0 } });
    expect(drag(130 + 450, 130)).toMatchObject({ target: { v1: 220 }, approach: { direction: 1, turns: 1 } });
    expect(drag(130 - 360, 130, { direction: 1, turns: 2 })).toMatchObject({ target: { v1: 130 }, approach: { direction: 1, turns: 1 } });
  });

  it("偏转旋钮一格一格拧过半圈，不会跳回短弧", () => {
    const swing = {
      object: { id: 1, controlType: "multiPointSwing" as const, modelRunDirection: 1 as const, motionParams: { y: { ...MOTION_DEFAULTS.yawY } } },
      snapshot: {
        descriptor: { id: 1, name: "飘摆", type: "lift-pitch", status: "ready", dimensions: [{ key: "tiltY", label: "偏转", unit: "°" }], rotaryAxis: "v3" },
        live: true, modelStatus: 16, positions: { y: 0 },
      } as unknown as ControlledObjectSnapshot,
    };
    const dimKey = Object.entries(DIMENSION_KEY_TO_VIRTUAL_AXIS).find(([, axis]) => axis === "v3")![0];
    swing.snapshot.descriptor.dimensions[0]!.key = dimKey;
    const armedEntries: GoReadyEntry[] = [];
    const target = manualPanelTarget({
      projectId: "p", selectedIds: [1], snapshots: [swing.snapshot], objects: [swing.object] as never, motors: [],
      dimensions: swing.snapshot.descriptor.dimensions, customParams: null, editingPose: false, entries: [],
      arm: (entries) => armedEntries.push(...entries), cancel: () => {},
    });
    const axis = target!.axes.find((item) => item?.preview)!;
    for (let step = 0; step < 20; step += 1) axis.preview!(10);
    expect(armedEntries.at(-1)).toMatchObject({ target: { v3: 200 }, approach: { direction: 1 } });
  });
});

describe("方向和圈数控件", () => {
  const items = (approach?: RotaryApproach) => rotaryTurnItems(participantsOf(table(1, 40)), "v1", armed(310, approach));

  it("两边写各要转多少，点了只报改动", () => {
    const onChange = vi.fn();
    render(<RotaryTurnControl label="虚轴1" items={items()} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "短弧" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "逆时针 90°" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "顺时针 270°" }));
    fireEvent.click(screen.getByRole("button", { name: "多转一圈" }));
    expect(onChange.mock.calls).toEqual([[{ way: 1 }], [{ moreTurns: 1 }]]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "少转一圈" }).disabled).toBe(true);
  });

  it("几台一起时写各有几台，圈数不同写 --；不知道起点时不写度数", () => {
    const [one] = items({ direction: 1, turns: 2 });
    const { rerender } = render(
      <RotaryTurnControl label="虚轴1" items={[one!, { from: 140, target: 90, sign: 1 }]} onChange={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "逆时针 1 台" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "顺时针 1 台" })).toBeTruthy();
    expect(screen.getByText("多转 -- 圈")).toBeTruthy();
    rerender(<RotaryTurnControl label="虚轴1" items={[{ target: 90, sign: 1 }]} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "顺时针" })).toBeTruthy();
  });

  it("圈数不会减到 0 以下；度数的简写", () => {
    expect(applyTurnChange({ sign: 1 }, { moreTurns: -1 })).toEqual({ direction: 0 });
    expect(applyTurnChange({ sign: -1, approach: { direction: 0, turns: 3 } }, { way: 1 })).toEqual({ direction: -1, turns: 3 });
    expect([270, 720, -810, 359.97].map(turnAmountText)).toEqual(["270°", "2 圈", "2 圈 90°", "1 圈"]);
  });
});
