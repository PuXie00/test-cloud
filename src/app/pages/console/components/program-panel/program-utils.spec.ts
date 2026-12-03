import { describe, expect, it } from "vitest";
import { groupProgramIndices } from "./program-utils";

describe("章节通道分组", () => {
  it("空章节包含十二个可用的空通道", () => {
    expect(groupProgramIndices([])).toEqual(Array.from({ length: 12 }, () => []));
  });

  it("按明确指定的通道分组并保留章内队列顺序", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({ channelIndex: i % 12 }));
    items[1] = { channelIndex: 0 };
    const channels = groupProgramIndices(items);
    expect(channels[0]).toEqual([0, 1, 12, 24]);
    expect(channels[1]).toEqual([13]);
    expect(channels[11]).toEqual([11, 23]);
  });
});
