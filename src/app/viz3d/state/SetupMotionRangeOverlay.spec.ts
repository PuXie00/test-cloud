// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { SetupMotionRangeReadout } from "./SetupMotionRangeController";
import { SetupMotionRangeOverlay } from "./SetupMotionRangeOverlay";

const readout: SetupMotionRangeReadout = {
  objectId: "1", name: "灯架", axis: "v1", unit: "mm", min: 200, max: 1500, phase: "toMax",
};

const rowText = (row: Element): (string | null | undefined)[] => [
  row.firstElementChild?.textContent,
  ...Array.from(row.lastElementChild!.children, (part) => part.textContent),
];

describe("SetupMotionRangeOverlay", () => {
  it("docks the compact readout at the bottom and flips only the movement arrow", () => {
    const host = document.createElement("div");
    const overlay = new SetupMotionRangeOverlay(host);
    const root = host.firstElementChild as HTMLDivElement;

    overlay.render([readout], "m");
    expect(root.style.bottom).toBe("12px");
    expect(root.style.right).toBe("12px");
    expect(root.style.pointerEvents).toBe("none");
    expect(rowText(root.firstElementChild!)).toEqual(["虚轴1", "0.2", "→", "1.5 m"]);

    const previous = root.firstElementChild;
    overlay.render([{ ...readout }], "m");
    expect(root.firstElementChild).toBe(previous);

    overlay.render([{ ...readout, phase: "toMin" }], "m");
    expect(rowText(root.firstElementChild!)).toEqual(["虚轴1", "0.2", "←", "1.5 m"]);

    overlay.render([], "m");
    expect(root.style.display).toBe("none");
    overlay.dispose();
    expect(host.childElementCount).toBe(0);
  });

  it("includes names only for multiple objects and highlights the current endpoint during a pause", () => {
    const host = document.createElement("div");
    const overlay = new SetupMotionRangeOverlay(host);
    const root = host.firstElementChild!;
    overlay.render([
      { ...readout, phase: "min" },
      { ...readout, objectId: "2", name: "灯杆", axis: "v3", min: -25, max: 45, unit: "°", phase: "max" },
    ], "m");

    const [first, second] = Array.from(root.children);
    expect(rowText(first!)).toEqual(["灯架 · 虚轴1", "0.2", "→", "1.5 m"]);
    expect(rowText(second!)).toEqual(["灯杆 · 虚轴3", "-25", "←", "45 °"]);
    expect(first!.lastElementChild!.firstElementChild!.classList.contains("bg-primary")).toBe(true);
    expect(second!.lastElementChild!.lastElementChild!.classList.contains("bg-primary")).toBe(true);
    expect(first!.lastElementChild!.lastElementChild!.classList.contains("bg-primary")).toBe(false);
    expect(second!.lastElementChild!.firstElementChild!.classList.contains("bg-primary")).toBe(false);
    overlay.dispose();
  });
});
