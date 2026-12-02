import { describe, expect, it } from "vitest";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import type { DimensionParticipant } from "../components/right-tab-panel/manual-control-tab/dimension-edit";
import type { GoReadyEntry } from "../hooks/go-ready";
import { buildManualGoDragEntries, manualGoHandleValues } from "./manual-go-handles";

const participant = (positions: ControlledObjectSnapshot["positions"] = { h: 100, p: 5 }): DimensionParticipant => ({
  objectId: "1",
  snapshot: { positions } as ControlledObjectSnapshot,
  axes: ["v1", "v2"],
  unitByAxis: { v1: "mm", v2: "°" },
  ranges: { v1: { min: 0, max: 200 }, v2: { min: -20, max: 20 } },
});

describe("manual GO axis handles", () => {
  it("starts at the queued axis target and holds the other axis at its known position", () => {
    expect(manualGoHandleValues(participant(), { objectId: "1", current: {}, target: { v1: 160 } })).toEqual({
      v1: 160,
      v2: 5,
    });
    expect(manualGoHandleValues(participant(), { objectId: "1", current: {}, target: { v1: 0 } }))
      .toEqual({ v1: 0, v2: 5 });
  });

  it("requires a queued finite target on an enabled axis, even with live or draft values", () => {
    const item = participant();
    expect(manualGoHandleValues(item)).toBeNull();
    expect(manualGoHandleValues(item, undefined, { v1: 140, v2: 5 })).toBeNull();
    for (const target of [{}, { v3: 90 }, { v1: Infinity }]) {
      expect(manualGoHandleValues(item, { objectId: "1", current: { v1: 120 }, target })).toBeNull();
    }
  });

  it("withholds handles when an enabled axis position is missing or a target has been dispatched", () => {
    expect(manualGoHandleValues(participant({ h: 100 }), { objectId: "1", current: {}, target: { v1: 80 } }))
      .toBeNull();
    const sent = { objectId: "1", current: {}, target: { v1: 110 }, dispatched: true };
    expect(manualGoHandleValues(participant(), sent)).toBeNull();
    expect(manualGoHandleValues(participant(), sent, { v1: 140, v2: 5 })).toBeNull();
  });

  it("clamps each axis drag and holds untouched axes in the returned GO target", () => {
    const entry: GoReadyEntry = { objectId: "1", current: {}, target: { v1: 160, v2: -10 } };
    const participants = [participant()];
    const updates = [{ objectId: "1", values: { v1: 250, v2: 20 } }];
    expect(buildManualGoDragEntries(participants, new Map([["1", entry]]), "v1", updates)).toEqual([
      { objectId: "1", target: { v1: 200, v2: -10 }, current: { v1: 100, v2: 5 } },
    ]);
    expect(buildManualGoDragEntries(participants, new Map(), "v1", updates)).toEqual([]);
  });

  it("leaves GO readiness untouched for a zero-distance, unknown, or non-finite drag", () => {
    const armed = new Map([["1", { objectId: "1", current: {}, target: { v1: 100 } }]]);
    expect(buildManualGoDragEntries([participant()], armed, "v1", [
      { objectId: "2", values: { v1: 140 } },
      { objectId: "1", values: { v1: Infinity } },
      { objectId: "1", values: { v1: 100 } },
    ])).toEqual([]);
  });

  it("includes only enabled axes in the committed target", () => {
    const lift = { ...participant({ h: 100, p: 44, y: -30 }), axes: ["v1"] as const };
    const armed = new Map([["1", { objectId: "1", current: {}, target: { v1: 105 } }]]);
    expect(buildManualGoDragEntries([lift], armed, "v1", [{ objectId: "1", values: { v1: 150 } }])[0]?.target)
      .toEqual({ v1: 150 });
  });

  it("does not move an untouched axis that is already outside its configured range", () => {
    const swing = participant({ h: 100, p: 22 });
    const armed = new Map([["1", { objectId: "1", current: {}, target: { v1: 105 } }]]);
    expect(buildManualGoDragEntries([swing], armed, "v1", [{ objectId: "1", values: { v1: 150 } }])[0]?.target)
      .toEqual({ v1: 150, v2: 22 });
  });
});
