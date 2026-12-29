import { describe, expect, it } from "vitest";
import { trackGroups, trackRowIndexOf, trackRows } from "./track-groups";

const objects = new Map(
  [
    { id: 1, name: "LED屏-01", color: "#2286EE" },
    { id: 2, name: "球-01", color: "#f360b4" },
    { id: 3, name: "LED屏-02", color: "#2286ee" },
    { id: 4, name: "球-02", color: "#f360b4" },
    { id: 5, name: "球-03", color: "#f360b4" },
    // 没配颜色（默认灰）的按名字
    { id: 6, name: "吊杆 1", color: "#869398" },
    { id: 7, name: "吊杆 2" },
    { id: 8, name: "转台", color: "#869398" },
  ].map((object) => [object.id, object]),
);
const ids = [...objects.keys()];

describe("轨道分组", () => {
  it("按颜色分，没配颜色的按名字去掉编号，顺序沿用轨道顺序", () => {
    expect(trackGroups(ids, objects, []).map(({ name, objectIds }) => [name, objectIds])).toEqual([
      ["LED屏", [1, 3]], ["球", [2, 4, 5]], ["吊杆", [6, 7]], ["转台", [8]],
    ]);
  });

  it("成员一样的快捷分组用它的名字；一种颜色里名字不同的写“某某 等”", () => {
    expect(trackGroups(ids, objects, [{ name: "球阵", objectIds: [5, 4, 2] }])[1]!.name).toBe("球阵");
    const mixed = new Map(objects).set(4, { id: 4, name: "灯笼-01", color: "#f360b4" });
    expect(trackGroups(ids, mixed, [])[1]!.name).toBe("球-01 等");
  });
});

describe("时间轴的行", () => {
  const named = [{ name: "后排", objectIds: [4, 5] }, { name: "跨组", objectIds: [1, 2] }];
  const groups = trackGroups(ids, objects, named);
  const show = (rows: ReturnType<typeof trackRows>) =>
    rows.map((row) => (row.kind === "group" ? `${row.saved ? "·" : row.expanded ? "▾" : "▸"}${row.group.name}` : `${row.nested ? "  " : ""}${row.objectId}`));

  it("一组一行，点开的列出单台；存过的小组排在所属的组下面，只有一台的组照常一行", () => {
    const rows = trackRows(groups, named, new Set([groups[1]!.key]));
    expect(show(rows)).toEqual(["▸LED屏", "▾球", "·后排", "  2", "  4", "  5", "▸吊杆", "8"]);
    expect([...trackRowIndexOf(rows)]).toEqual([[1, 0], [3, 0], [2, 3], [4, 4], [5, 5], [6, 6], [7, 6], [8, 7]]);
  });
});
