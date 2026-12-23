import { describe, expect, it } from "vitest";
import type { ControlledObject, Motor, Plc } from "../components/right-sidebar/config-wizard/config-wizard-types";
import type { ScannedMaster } from "./plc-runtime-types";
import {
  applyScanChangesToSetup,
  NO_SCAN_CHOICES,
  planScan,
  type ScanChoices,
} from "./scan-changes";
import { rememberSeen, summarizeScan } from "./scan-memory";

const A = "YZ_AXIS_HOIST_500KG"; // gourdNo 253
const B = "YZ_AXIS_HOIST_2000KG"; // 型号表里没有对应的码，只用作「工程里是别的型号」

const plc = (id: number, ip = `192.168.1.${id}`): Plc => ({ id, ip, masterTypeId: "AC802_0", status: "offline" });
const motor = (id: number, plcId = 1, patch: Partial<Motor> = {}): Motor => ({
  id, plcId, productModel: A, busNo: 0, axisType: 0, nodeAddress: null, discoveryId: null, selected: true,
  controlledObjectId: null, axisKey: null, params: { workingStroke: 1 }, ...patch,
});
const master = (ip: string, axes: number | number[], plcModel = 4): ScannedMaster => ({
  ip, plcModel,
  axis: (typeof axes === "number" ? Array<number>(axes).fill(253) : axes)
    .map((gourdNo, slaveNo) => ({ busNo: 0, slaveNo, gourdNo })),
});
const setupOf = (plcs: Plc[], motors: Motor[]) => ({ objects: [] as ControlledObject[], plcs, motors });
const choices = (patch: Partial<ScanChoices>): ScanChoices => ({ ...NO_SCAN_CHOICES, ...patch });
const none = new Set<number>();
const params = (productModel: string) => ({ workingStroke: productModel === A ? 500 : 2000 });

describe("扫描结果和工程的差异", () => {
  it("都对上时没有要处理的", () => {
    const plan = planScan([master("192.168.1.1", 2)], setupOf([plc(1)], [motor(10), motor(11)]), NO_SCAN_CHOICES, none);
    expect(plan).toMatchObject({ newMasters: [], masters: [], matchedMotors: 2, count: 0 });
  });

  it("新主控默认连同电机加入；多出来、没扫到、型号不同的默认都不动", () => {
    const plan = planScan(
      [master("192.168.1.1", 4), master("192.168.1.2", 1), master("192.168.1.9", 12)],
      setupOf([plc(1), plc(2), plc(3)], [motor(10), motor(11, 1, { productModel: B }), motor(20, 2), motor(21, 2), motor(30, 3)]),
      NO_SCAN_CHOICES, none,
    );
    expect(plan.newMasters).toMatchObject([{ picked: true, replaceId: null, ports: [{ busNo: 0, total: 12, count: 12 }] }]);
    expect(plan.masters.map(({ plc: { id }, master: found, ports }) => [id, !!found, ports.map(({ surplus }) => surplus)]))
      .toEqual([[1, true, [2]], [2, true, [-1]], [3, false, []]]);
    expect(plan.masters[0]!.ports[0]!.modelDiffs).toMatchObject([
      { productModel: B, axis: { productModel: A }, motors: [{ index: 1 }], fixable: [11], fixed: false },
    ]);
    expect(plan.matchedMotors).toBe(2);
    expect(plan.count).toBe(1);
    expect(plan.changes).toMatchObject({ newMasters: [{ ip: "192.168.1.9" }], masters: [], ports: [], motorModels: [] });
  });

  it("多出来的分不出是哪台就接在末尾，型号能看出位置时自动对齐", () => {
    const add = choices({ portChanges: new Map([["1:0", { count: 1 }]]) });
    const same = planScan([master("192.168.1.1", 3)], setupOf([plc(1)], [motor(10), motor(11)]), add, none);
    expect(same.masters[0]!.ports[0]!.change).toEqual({ change: 1, at: 2 });

    // 两台 A 中间接进一台别的型号：不处理时第 2 台看着型号不同，接对位置就都对上了
    const inserted = [master("192.168.1.1", [253, 99, 253])];
    const two = setupOf([plc(1)], [motor(10), motor(11)]);
    expect(planScan(inserted, two, NO_SCAN_CHOICES, none).masters[0]!.ports[0]!.modelDiffs)
      .toMatchObject([{ motors: [{ index: 1 }] }]);
    expect(planScan(inserted, two, add, none).masters[0]!.ports[0]).toMatchObject({
      change: { change: 1, at: 1 }, modelDiffs: [],
    });

    // 工程 A、B、A，现场只剩两台 A：拆掉的是中间那台 B
    const three = setupOf([plc(1)], [motor(10), motor(11, 1, { productModel: B }), motor(12)]);
    expect(planScan([master("192.168.1.1", 2)], three, add, none).changes.ports[0]!.remove).toEqual([11]);
  });

  it("操作员选的位置优先；已耦合的电机不能错位，也不能删", () => {
    const motors = [motor(10), motor(11), motor(12)];
    const at = (position: number, locked: ReadonlySet<number>) => planScan(
      [master("192.168.1.1", 4)], setupOf([plc(1)], motors),
      choices({ portChanges: new Map([["1:0", { count: 1, at: position }]]) }), locked,
    ).masters[0]!.ports[0]!;
    expect(at(0, none).change.at).toBe(0);
    expect(at(0, new Set([11]))).toMatchObject({ minAt: 2, change: { change: 1, at: 2 } });

    const remove = (locked: ReadonlySet<number>) => planScan(
      [master("192.168.1.1", 2)], setupOf([plc(1)], motors),
      choices({ portChanges: new Map([["1:0", { count: 1, at: 0 }]]) }), locked,
    );
    expect(remove(none).changes.ports).toEqual([{ plcId: 1, busNo: 0, at: 0, add: [], remove: [10] }]);
    expect(remove(new Set([10])).changes.ports).toEqual([{ plcId: 1, busNo: 0, at: 1, add: [], remove: [11] }]);
    expect(remove(new Set([12])).changes.ports).toEqual([]);
  });

  it("同样的型号差异合成一条一起改；认不出的型号不能改，已耦合的跳过", () => {
    const own = [motor(10, 1, { productModel: B }), motor(11, 1, { productModel: B }), motor(12), motor(13, 1, { productModel: B })];
    const scanned = [master("192.168.1.1", [253, 253, 99, 253])];
    const plan = (fixed: number[], locked: ReadonlySet<number>) =>
      planScan(scanned, setupOf([plc(1)], own), choices({ fixedModels: new Set(fixed) }), locked);
    const [same, unknown] = plan([10, 11, 12, 13], none).masters[0]!.ports[0]!.modelDiffs;
    expect(same!.motors.map(({ index }) => index)).toEqual([0, 1, 3]);
    expect(unknown).toMatchObject({ axis: { productModel: null, gourdNo: 99 }, fixable: [], fixed: false });
    expect(plan([10, 11, 12, 13], none)).toMatchObject({
      count: 1, changes: { motorModels: [10, 11, 13].map((motorId) => ({ motorId, productModel: A })) },
    });
    expect(plan([11, 13], new Set([10])).changes.motorModels.map(({ motorId }) => motorId)).toEqual([11, 13]);
  });

  it("新主控可以替换没扫到的主控：按新主控的电机重新比对，一台只能被替换一次", () => {
    const setup = setupOf([plc(1), plc(2)], [motor(10), motor(11), motor(20, 2)]);
    const scanned = [master("192.168.1.2", 1), master("192.168.1.8", 3), master("192.168.1.9", 3)];
    const plan = planScan(scanned, setup, choices({
      replacements: new Map([["192.168.1.8", 1], ["192.168.1.9", 1]]),
    }), none);
    expect(plan.newMasters.map(({ replaceId }) => replaceId)).toEqual([1, null]);
    expect(plan.masters).toMatchObject([{ plc: { id: 1 }, master: { ip: "192.168.1.8" }, ports: [{ surplus: 1 }] }]);
    expect(plan.changes.masters).toEqual([{ plcId: 1, ip: "192.168.1.8" }]);
    expect(plan.changes.newMasters.map(({ ip }) => ip)).toEqual(["192.168.1.9"]);
    // 在线的主控不能被替换
    const online = planScan(scanned, setup, choices({ replacements: new Map([["192.168.1.8", 2]]) }), none);
    expect(online.newMasters[0]!.replaceId).toBeNull();
  });
});

describe("一次应用", () => {
  it("删除、改型号、接入、替换和新增主控一起改完，绑定和其余电机不动", () => {
    const bound = { controlledObjectId: 50, axisKey: "0" };
    const setup = setupOf(
      [plc(1), plc(2), plc(3)],
      [motor(10, 1, { ...bound, productModel: B }), motor(11), motor(20, 2, bound), motor(21, 2), motor(30, 3, bound)],
    );
    const plan = planScan(
      [master("192.168.1.1", 4), master("192.168.1.2", 1), master("192.168.1.8", 1), master("192.168.1.9", 3)],
      setup,
      choices({
        portChanges: new Map([["1:0", { count: 2, at: 1 }], ["2:0", { count: 1 }]]),
        fixedModels: new Set([10]),
        replacements: new Map([["192.168.1.8", 3]]),
        newMasterCounts: new Map([["192.168.1.9:0", 2]]),
      }), none,
    );
    expect(plan.count).toBe(5);
    const next = applyScanChangesToSetup(setup, plan.changes, params);
    const port = (plcId: number) => next.motors.filter((item) => item.plcId === plcId);
    expect(port(1).map(({ id }) => [10, 11].includes(id) ? id : "新")).toEqual([10, "新", "新", 11]);
    expect(port(1)[0]).toMatchObject({ ...bound, productModel: A, params: { workingStroke: 500 } });
    expect(port(2).map(({ id }) => id)).toEqual([20]);
    expect(port(3)).toEqual([setup.motors[4]]);
    expect(next.plcs.map(({ ip }) => ip)).toEqual(["192.168.1.1", "192.168.1.2", "192.168.1.8", "192.168.1.9"]);
    expect(port(next.plcs[3]!.id)).toHaveLength(2);
    const ids = [...next.plcs, ...next.motors].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("要不要弹出扫描结果", () => {
  const setup = setupOf([plc(1)], [motor(10), motor(11)]);
  const nothing = { masters: [], motors: {}, models: {} };

  it.each([
    ["都对上", [master("192.168.1.1", 2)], false],
    ["多出电机", [master("192.168.1.1", 3)], true],
    ["少了电机", [master("192.168.1.1", 1)], true],
    ["电机型号不同", [master("192.168.1.1", [253, 99])], true],
    ["主控型号不同", [master("192.168.1.1", 2, 77)], true],
    ["主控没扫到", [], true],
    ["有新主控", [master("192.168.1.1", 2), master("192.168.1.9", 0)], true],
  ])("%s", (_name, masters, needsDecision) => {
    expect(summarizeScan(masters, setup, nothing).needsDecision).toBe(needsDecision);
  });

  it("看过、留着没动的记下来，同样的结果不再弹；有新变化时再弹", () => {
    const masters = [master("192.168.1.1", [253, 99, 253, 253], 77), master("192.168.1.9", 3)];
    const seen = rememberSeen(nothing, planScan(masters, setup, choices({
      skippedMasters: new Set(["192.168.1.9"]),
    }), none), null);
    expect(summarizeScan(masters, setup, seen)).toEqual({
      needsDecision: false, seenMasters: 1, seenMotors: 2, seenModels: 2,
    });
    const again = (first: ScannedMaster) => summarizeScan([first, masters[1]!], setup, seen).needsDecision;
    expect(again(master("192.168.1.1", [253, 99, 253, 253, 253], 77))).toBe(true);
    expect(again(master("192.168.1.1", [99, 253, 253, 253], 77))).toBe(true);
    expect(again(master("192.168.1.1", [253, 98, 253, 253], 77))).toBe(true);
    expect(again(master("192.168.1.1", [253, 99, 253, 253], 78))).toBe(true);
  });

  it("没扫到的每次都弹，关掉也不算看过", () => {
    for (const masters of [[], [master("192.168.1.1", 1)]]) {
      const seen = rememberSeen(nothing, planScan(masters, setup, NO_SCAN_CHOICES, none), null);
      expect(summarizeScan(masters, setup, seen).needsDecision).toBe(true);
    }
  });

  it("没决定就关掉的新主控下次照样弹；新主控少加的几台按它的新 id 记", () => {
    const masters = [master("192.168.1.1", 2), master("192.168.1.9", 3)];
    const plan = planScan(masters, setup, choices({ newMasterCounts: new Map([["192.168.1.9:0", 1]]) }), none);
    expect(rememberSeen(nothing, plan, null)).toEqual(nothing);
    expect(rememberSeen(nothing, plan, [77]).motors).toEqual({ "77:0": 2 });
  });
});
