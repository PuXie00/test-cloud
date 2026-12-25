// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlledObjectSnapshot } from "./monitor-data";
import { ObjectMonitorTable, sortMonitorObjects } from "./object-monitor-table";

vi.mock("@/app/project/display-length-unit-provider", () => ({
  useSessionDisplayLengthUnit: () => "m",
}));

const snapshot = (
  id: number,
  name: string,
  dimensions: ControlledObjectSnapshot["descriptor"]["dimensions"],
  positions: ControlledObjectSnapshot["positions"],
): ControlledObjectSnapshot => ({
  descriptor: { id, name, type: "lift-truss", status: "ready", dimensions },
  values: {},
  targets: {},
  speed: 0,
  torquePercent: 0,
  temperatureC: 0,
  history: [],
  live: true,
  positions,
  modelStatus: null,
});

const swingDims = (unit = "mm") => [
  { key: "height", label: "升降", unit },
  { key: "pitch", label: "摆动 X", unit: "°" },
  { key: "yaw", label: "摆动 Y", unit: "°" },
];

afterEach(() => cleanup());

describe("物体监控表格", () => {
  it("名称前是物体颜色的色块，未耦合的断开；H 列用物体自己的单位，旋转类不被当成长度换算", () => {
    render(
      <ObjectMonitorTable
        snapshots={[
          snapshot(1, "转台", [{ key: "rotation", label: "旋转", unit: "°" }], { h: 90 }),
          snapshot(2, "灯架", swingDims(), { h: 1500, p: 5 }),
        ]}
        objectById={new Map([[1, { color: "#2286ee" }], [2, { color: "#d0bd03" }]])}
        uncoupledIds={new Set([2])}
        selectedIds={[]}
        onSelect={vi.fn()}
        sort={null}
        onSort={vi.fn()}
      />,
    );

    const rowOf = (name: string) => screen.getByText(name).closest("tr")!.textContent;
    const markOf = (name: string) => screen.getByText(name).querySelector<HTMLElement>("[data-coupling]")!;
    expect(["转台", "灯架"].map(name => markOf(name).dataset.coupling)).toEqual(["whole", "split"]);
    expect((markOf("转台").firstElementChild as HTMLElement).style.backgroundColor).toBe("rgb(34, 134, 238)");
    expect(rowOf("转台")).toContain("90.0 °");
    expect(rowOf("转台")).not.toContain(" m");
    expect(rowOf("灯架")).toContain("1.5000 m");
    expect(rowOf("灯架")).toContain("5.0 °");
  });

  it("物体没有的虚轴留空，主控报 0 也不写、不参与排序；有轴没读数写「—」", () => {
    const zeros = { h: 0, p: 0, y: 0 };
    const rows = [
      snapshot(1, "转台", [{ key: "angle", label: "旋转", unit: "°" }], zeros),
      snapshot(2, "灯架甲", swingDims(), { h: 0, p: 3, y: 0 }),
      snapshot(3, "灯架乙", swingDims(), null),
      snapshot(4, "灯架丙", swingDims(), { h: 0, p: -2, y: 0 }),
      snapshot(5, "轨道车", [], zeros),
    ];
    render(
      <ObjectMonitorTable snapshots={rows} objectById={new Map()} uncoupledIds={new Set()} selectedIds={[]}
        onSelect={vi.fn()} sort={null} onSort={vi.fn()} />,
    );
    const axesOf = (name: string) =>
      [...screen.getByText(name).closest("tr")!.cells].slice(2).map(cell => cell.textContent);
    expect(axesOf("转台")).toEqual(["0.0 °", "", ""]);
    expect(axesOf("灯架甲")).toEqual(["0.0000 m", "3.0 °", "0.0 °"]);
    expect(axesOf("灯架乙")).toEqual(["—", "—", "—"]);
    expect(axesOf("轨道车")).toEqual(["", "", ""]);
    // 没有 P 的排在最后，不会按 0 插到 -2 和 3 中间
    expect(sortMonitorObjects(rows, { key: "p", direction: "ascending" }).map(row => row.descriptor.id))
      .toEqual([4, 2, 1, 3, 5]);
  });

  it("按状态优先级排序", () => {
    const states = ["offline", "running", "disabled", "warning", "alarm", "ready"] as const;
    const rows = states.map((status, index) => {
      const row = snapshot(index, status, [], null);
      row.descriptor.status = status;
      return row;
    });
    const sorted = sortMonitorObjects(rows, { key: "status", direction: "ascending" });
    expect(sorted.map(row => row.descriptor.status)).toEqual(["alarm", "warning", "running", "ready", "disabled", "offline"]);
    // 两个不同状态码都显示「未耦合」；排序时聚到同组，保留原相对顺序。
    const ready = [2, 16, 1].map(modelStatus => ({
      ...snapshot(modelStatus, String(modelStatus), [], null), modelStatus,
    }));
    expect(sortMonitorObjects(ready, { key: "status", direction: "ascending" }).map(row => row.modelStatus))
      .toEqual([16, 2, 1]);
  });

  it("H 按单位分组并比较原始数值，P 和 Y 直接按角度排序；空值均置后", () => {
    const rows = [
      snapshot(1, "转台甲", swingDims("°"), { h: 16, p: 80, y: -8 }),
      snapshot(2, "灯架甲", swingDims(), { h: 15.02, p: 9 }),
      snapshot(3, "转台乙", swingDims("°"), { h: -15, y: 10 }),
      snapshot(4, "灯架乙", swingDims(), { h: 15.01, p: -1, y: 2 }),
      snapshot(5, "无反馈", swingDims("°"), null),
    ];
    const sort = (key: string, direction: "ascending" | "descending") => sortMonitorObjects(rows, { key, direction });
    const ids = (data: typeof rows) => data.map(row => row.descriptor.id);
    for (const direction of ["ascending", "descending"] as const) {
      const sorted = sort("h", direction);
      expect(sorted.at(-1)?.descriptor.id).toBe(5);
      const groups = sorted.slice(0, -1).map(row => row.descriptor.dimensions[0]!.unit);
      expect(groups[0]).toBe(groups[1]);
      expect(groups[2]).toBe(groups[3]);
      expect(groups[0]).not.toBe(groups[3]);
      expect(ids(sorted.filter(row => row.descriptor.dimensions[0]!.unit === "mm")))
        .toEqual(direction === "ascending" ? [4, 2] : [2, 4]);
    }
    expect(ids(sort("p", "ascending"))).toEqual([4, 2, 1, 3, 5]);
    expect(ids(sort("y", "descending"))).toEqual([3, 4, 1, 2, 5]);
  });
});
