import { describe, expect, it } from "vitest";
import { deviceOwnersOf, isPreparationStale, nextPlcSessions, NO_PLC_SESSIONS } from "./plc-sessions";
import { testSessions } from "./plc-sessions.fixture";

const usable = (...plcIds: number[]) => plcIds.map((plcId) => ({ plcId, simulation: false }));

describe("各主控的会话", () => {
  it("没变化时是原来那份；掉线再连上换 id，只影响它自己", () => {
    const first = nextPlcSessions(NO_PLC_SESSIONS, usable(1, 2), "a");
    expect(nextPlcSessions(first, usable(1, 2), "a")).toBe(first);
    const dropped = nextPlcSessions(first, usable(1), "a");
    expect([...dropped.keys()]).toEqual([1]);
    expect(dropped.get(1)).toBe(first.get(1));
    const back = nextPlcSessions(dropped, usable(1, 2), "a");
    expect(back.get(1)).toBe(first.get(1));
    expect(back.get(2)!.id).not.toBe(first.get(2)!.id);
    expect(isPreparationStale(first, dropped)).toBe(false);
    expect(isPreparationStale(first, back)).toBe(false);
  });

  it("切过仿真只作废用到这台的准备；总停、换工程（basis 变）全部作废", () => {
    const first = nextPlcSessions(NO_PLC_SESSIONS, usable(1, 2), "a");
    const switched = nextPlcSessions(first, [{ plcId: 1, simulation: false }, { plcId: 2, simulation: true }], "a");
    const only = (plcId: number) => new Map([[plcId, first.get(plcId)!]]);
    expect(isPreparationStale(only(1), switched)).toBe(false);
    expect(isPreparationStale(only(2), switched)).toBe(true);
    expect(isPreparationStale(only(1), nextPlcSessions(first, usable(1, 2), "b"))).toBe(true);
  });
});

describe("按设备查", () => {
  const sessions = testSessions({ 1: [1, 11], 2: [2, 12], 3: [3] }, { 1: {}, 3: { simulation: true } }, [2]);

  it("所在主控不能用、没有设备时没有会话；别的主控不影响", () => {
    expect(sessions.keyOf([1, 11])).toBe(sessions.keyOf([11]));
    expect(sessions.keyOf([1])).not.toBe(sessions.keyOf([1, 3]));
    expect([sessions.keyOf([1, 2]), sessions.keyOf([])]).toEqual([null, null]);
    expect([...sessions.of([1, 2, 3]).keys()]).toEqual([1, 3]);
    expect(sessions.plcOf(12)).toBe(2);
  });

  it("没绑电机的模型不知道归谁，按全部能用的主控算", () => {
    expect(sessions.keyOf([99])).toBe(sessions.keyOf([1, 3]));
    expect([...sessions.of([99]).keys()]).toEqual([1, 3]);
    expect(testSessions({ 1: [1] }, {}).keyOf([99])).toBeNull();
  });

  it("有的仿真有的实机", () => {
    expect(sessions.isMixedSimulation([1, 3])).toBe(true);
    // 离线那台不算
    expect(sessions.isMixedSimulation([1, 2])).toBe(false);
  });

  it("停止、取消只发给还连着的；全断开时照发，让它报失败", () => {
    expect(sessions.reachable([1, 2, 3])).toEqual([1, 3]);
    expect(sessions.reachable([2, 12])).toEqual([2, 12]);
    expect(sessions.reachable([99, 2])).toEqual([99]);
  });

  it("模型跟着它绑的电机走", () => {
    expect([...deviceOwnersOf([
      { id: 11, plcId: 1, controlledObjectId: 5 }, { id: 12, plcId: 1, controlledObjectId: 5 }, { id: 13, plcId: 2, controlledObjectId: null },
    ])]).toEqual([[11, 1], [5, 1], [12, 1], [13, 2]]);
  });
});
