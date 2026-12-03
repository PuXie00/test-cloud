// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthProvider } from "@/app/auth/auth-provider";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { axisMotionCruiseSpeed } from "@/app/project/action-sequence/axis-motion";
import { resolveActionSequence, segmentAxisMotion } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { ActionParameterTable } from "@/app/pages/console/components/triple-display/action-parameter-table";

const sequence: ActionSequenceConfig = {
  id: 2, name: "起景", trajectoryMode: false, segments: [],
  blocks: [
    { id: "a", objectId: 1, kind: "pose", atMs: 0, pose: { v1: 0 } },
    { id: "b", objectId: 1, kind: "pose", atMs: 1000, pose: { v1: 620 } },
    { id: "c", objectId: 2, kind: "pose", atMs: 0, pose: { v1: 0 } },
    { id: "d", objectId: 2, kind: "pose", atMs: 1000, pose: { v1: 45 } },
  ],
};
const objects = [
  { id: 1, name: "升降", unit: "m", enabledAxes: ["v1"], controlType: "singlePointMove" },
  { id: 2, name: "转台", unit: "m", enabledAxes: ["v1"], controlType: "continuousRotation" },
];
let selectedId = 1;
vi.mock("@/app/pages/console/components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({ sequences: [sequence], sequence, selection: null, cursorMs: 0, timelineObjects: objects }),
}));
vi.mock("@/app/project/use-project-document", () => ({ useProjectDocument: () => ({ motion: { actionSequences: [sequence] } }) }));
vi.mock("@/app/pages/console/hooks/use-sequence-preview", () => ({ useSequencePreview: () => ({ sequenceId: null }) }));
vi.mock("@/app/pages/console/hooks/use-selection", () => ({ useSelection: () => ({ selectedId, select: vi.fn() }) }));
vi.mock("@/app/pages/console/hooks/use-exec-cards", () => ({ useExecCards: () => ({ cards: [] }) }));
vi.mock("@/app/pages/console/hooks/use-executor-slots", () => ({ useExecutorSlots: () => ({ faderSlots: [{sequence}] }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["mm", "m"] as const)("uses the logged-in user's %s preference for position and speed while rotation retains degrees", async (displayLengthUnit) => {
  vi.stubGlobal("authAPI", { current: async () => ({ ok: true, data: { user: { preferences: { displayLengthUnit } }, permissions: [] } }) });
  const view = () => <AuthProvider><DisplayLengthUnitProvider><ActionParameterTable editing={false} channelIndex={0} /></DisplayLengthUnitProvider></AuthProvider>;
  selectedId = 1;
  const rendered = render(view());
  expect(await screen.findByText(displayLengthUnit === "mm" ? "V1 620.0 mm" : "V1 0.6200 m")).toBeTruthy();
  expect(screen.getByText("V1 45.0 °")).toBeTruthy();
  const resolved = resolveActionSequence(sequence);
  const cruise = (id: number) => axisMotionCruiseSpeed(segmentAxisMotion(resolved.segments.find((s) => s.objectId === id)!, "v1"));
  const lift = cruise(1);
  expect(screen.getByText(displayLengthUnit === "mm" ? lift.toFixed(1) + " mm/s" : (lift / 1000).toFixed(4) + " m/s")).toBeTruthy();
  selectedId = 2;
  rendered.rerender(view());
  expect(screen.getByText(cruise(2).toFixed(1) + " °/s")).toBeTruthy();
});
