import type { WizardSetupState } from "@/app/project/setup-persist";
import type {
  BusNo,
  Motor,
  Plc,
} from "../components/right-sidebar/config-wizard/config-wizard-types";
import { insertMotorsAtBusEnd } from "./motor-bus-order";
import {
  isLibraryMasterType,
  lookupMasterTypeIdByPlcModel,
  resolveMasterTypeIdByPlcModel,
  resolveProductModelByGourdNo,
} from "./motor-config";
import {
  BUS_NOS,
  filterNewMasters,
  findScannedMaster,
  normalizeIp,
  toRealAxes,
  type RealAxis,
} from "./plc-online";
import type { ScannedMaster } from "./plc-runtime-types";
import { allocateSetupEntityIdsInProject, toSetupEntityIdSource } from "./setup-entity-id";

/** 在口内第 at 台（从 0 起）的位置接入 change 台；change 为负就是从这里起拆掉几台 */
export type PortChange = { change: number; at: number };

/** 操作员在扫描结果里的选择；没选过的按默认：新主控连同电机都加入，其余不动 */
export type ScanChoices = {
  /** 不加入的新主控（IP） */
  skippedMasters: ReadonlySet<string>;
  /** 新主控（IP）用来替换工程里的哪台主控 */
  replacements: ReadonlyMap<string, number>;
  /** 新主控每个口加入前几台，键见 portKey */
  newMasterCounts: ReadonlyMap<string, number>;
  /** 工程里主控的每个口加入或删除几台、在哪里，键见 portKey */
  portChanges: ReadonlyMap<string, { count: number; at?: number }>;
  /** 改成实际型号的主控、电机（工程内 id 不重复） */
  fixedModels: ReadonlySet<number>;
};

export const NO_SCAN_CHOICES: ScanChoices = {
  skippedMasters: new Set(),
  replacements: new Map(),
  newMasterCounts: new Map(),
  portChanges: new Map(),
  fixedModels: new Set(),
};

export const portKey = (owner: string | number, busNo: BusNo): string => `${owner}:${busNo}`;

export type ScanChanges = {
  newMasters: { ip: string; plcModel: number; axes: RealAxis[] }[];
  masters: { plcId: number; ip?: string; masterTypeId?: string }[];
  ports: { plcId: number; busNo: BusNo; at: number; add: string[]; remove: number[] }[];
  motorModels: { motorId: number; productModel: string }[];
};

export type NewMasterPlan = {
  master: ScannedMaster;
  picked: boolean;
  replaceId: number | null;
  ports: { busNo: BusNo; total: number; count: number }[];
};

/** 同一个口上，工程和实际都是同一对型号的几台，一起决定改不改 */
export type ModelDiff = {
  /** 工程里的型号 */
  productModel: string;
  /** 其中一根实轴，看实际型号；认不出的 productModel 为 null */
  axis: RealAxis;
  motors: { motor: Motor; index: number }[];
  /** 能改的几台：认得出型号，也没耦合 */
  fixable: number[];
  fixed: boolean;
};

export type PortPlan = {
  busNo: BusNo;
  motors: Motor[];
  axes: RealAxis[];
  /** 多出来的台数；没扫到为负 */
  surplus: number;
  change: PortChange;
  /** 能选的最靠前位置：已耦合的电机不能删，也不能错位 */
  minAt: number;
  modelDiffs: ModelDiff[];
};

export type MasterPlan = {
  plc: Plc;
  /** 没扫到为 null */
  master: ScannedMaster | null;
  /** 主控型号与工程不同。known 是认得出；typeId 是能改成的型号，型号库里没有的为 null */
  modelDiff: { known: boolean; typeId: string | null; fixed: boolean } | null;
  /** 有差异的从站口 */
  ports: PortPlan[];
};

export type ScanPlan = {
  newMasters: NewMasterPlan[];
  /** 工程里有差异的主控 */
  masters: MasterPlan[];
  /** 没扫到、可以被新主控替换的主控 */
  missing: Plc[];
  /** 已经对上的电机台数 */
  matchedMotors: number;
  changes: ScanChanges;
  /** 要应用的项数 */
  count: number;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 接入或拆掉之后，原来第 index 台对应哪根实轴；拆掉的为 null */
const axisIndexAfter = (index: number, { change, at }: PortChange): number | null => {
  if (index < at) return index;
  if (change >= 0) return index + change;
  return index < at - change ? null : index + change;
};

const mismatchesAfter = (motors: readonly Motor[], axes: readonly RealAxis[], change: PortChange) =>
  motors.flatMap((motor, index) => {
    const position = axisIndexAfter(index, change);
    const axis = position === null ? undefined : axes[position];
    return axis && axis.productModel !== motor.productModel ? [{ motor, index, axis }] : [];
  });

/** 扫描只有台数和型号：挑型号对得最齐的位置，分不出来就在末尾 */
const likelyPosition = (
  motors: readonly Motor[], axes: readonly RealAxis[], change: number, minAt: number,
): number => {
  let best = motors.length + Math.min(0, change);
  let fewest = mismatchesAfter(motors, axes, { change, at: best }).length;
  for (let at = best - 1; at >= minAt && fewest > 0; at -= 1) {
    const count = mismatchesAfter(motors, axes, { change, at }).length;
    if (count < fewest) {
      best = at;
      fewest = count;
    }
  }
  return best;
};

const planPort = (
  plc: Plc, busNo: BusNo, motors: Motor[], axes: RealAxis[], choices: ScanChoices, locked: ReadonlySet<number>,
): PortPlan => {
  const surplus = axes.length - motors.length;
  const minAt = motors.findLastIndex((motor) => locked.has(motor.id)) + 1;
  const last = motors.length + Math.min(0, surplus);
  const choice = choices.portChanges.get(portKey(plc.id, busNo));
  const count = surplus < 0 && minAt > last ? 0 : clamp(choice?.count ?? 0, 0, Math.abs(surplus));
  // 没扫到的要么保留，要么整段删掉
  const change = surplus < 0 ? (count > 0 ? surplus : 0) : count;
  const at = change === 0 ? motors.length
    : choice?.at === undefined ? likelyPosition(motors, axes, change, minAt) : clamp(choice.at, minAt, last);
  const modelDiffs = new Map<string, ModelDiff>();
  for (const { motor, index, axis } of mismatchesAfter(motors, axes, { change, at })) {
    const key = `${motor.productModel}/${axis.productModel ?? axis.gourdNo}`;
    const group = modelDiffs.get(key) ?? { productModel: motor.productModel, axis, motors: [], fixable: [], fixed: false };
    group.motors.push({ motor, index });
    if (axis.productModel !== null && !locked.has(motor.id)) group.fixable.push(motor.id);
    modelDiffs.set(key, group);
  }
  return {
    busNo, motors, axes, surplus, change: { change, at }, minAt,
    modelDiffs: [...modelDiffs.values()].map((group) => ({
      ...group, fixed: group.fixable.some((id) => choices.fixedModels.has(id)),
    })),
  };
};

const portsOf = (axes: readonly RealAxis[]) =>
  BUS_NOS.map((busNo) => ({ busNo, axes: axes.filter((axis) => axis.busNo === busNo) }));

/** 把扫描结果、工程和操作员的选择合成弹窗里要显示的差异，以及要应用的改动 */
export const planScan = (
  masters: readonly ScannedMaster[],
  setup: Pick<WizardSetupState, "plcs" | "motors">,
  choices: ScanChoices,
  locked: ReadonlySet<number>,
): ScanPlan => {
  const missing = setup.plcs.filter((plc) => !findScannedMaster(masters, plc.ip));
  const taken = new Set<number>();
  const newMasters = filterNewMasters(masters, setup.plcs).map((master): NewMasterPlan => {
    const ip = normalizeIp(master.ip);
    const picked = !choices.skippedMasters.has(ip);
    const wanted = choices.replacements.get(ip);
    // 一台主控只能被一台新主控替换
    const replaceId = picked && wanted !== undefined && !taken.has(wanted) && missing.some((plc) => plc.id === wanted)
      ? wanted : null;
    if (replaceId !== null) taken.add(replaceId);
    return {
      master, picked, replaceId,
      ports: portsOf(toRealAxes(master.axis ?? []))
        .filter(({ axes }) => axes.length > 0)
        .map(({ busNo, axes }) => ({
          busNo,
          total: axes.length,
          count: clamp(choices.newMasterCounts.get(portKey(ip, busNo)) ?? axes.length, 0, axes.length),
        })),
    };
  });

  const changes: ScanChanges = { newMasters: [], masters: [], ports: [], motorModels: [] };
  for (const { master, picked, replaceId, ports } of newMasters) {
    if (!picked || replaceId !== null) continue;
    const axes = toRealAxes(master.axis ?? []);
    changes.newMasters.push({
      ip: normalizeIp(master.ip),
      plcModel: master.plcModel,
      axes: ports.flatMap(({ busNo, count }) => axes.filter((axis) => axis.busNo === busNo && axis.index < count)),
    });
  }

  let matchedMotors = 0;
  let fixedGroups = 0;
  const plans: MasterPlan[] = [];
  for (const plc of setup.plcs) {
    const replacement = newMasters.find((item) => item.replaceId === plc.id)?.master;
    const master = replacement ?? findScannedMaster(masters, plc.ip) ?? null;
    if (!master) {
      plans.push({ plc, master, modelDiff: null, ports: [] });
      continue;
    }
    const own = setup.motors.filter((motor) => motor.plcId === plc.id);
    const all = portsOf(toRealAxes(master.axis ?? [])).map(({ busNo, axes }) =>
      planPort(plc, busNo, own.filter((motor) => motor.busNo === busNo), axes, choices, locked));
    const ports = all.filter((port) => port.surplus !== 0 || port.modelDiffs.length > 0);
    const scannedType = lookupMasterTypeIdByPlcModel(master.plcModel);
    const typeId = isLibraryMasterType(scannedType) ? scannedType : null;
    const modelDiff = scannedType !== null && scannedType === plc.masterTypeId ? null
      : { known: scannedType !== null, typeId, fixed: typeId !== null && choices.fixedModels.has(plc.id) };
    for (const { motors, axes, modelDiffs } of all) {
      matchedMotors += Math.min(motors.length, axes.length) -
        modelDiffs.reduce((sum, group) => sum + group.motors.length, 0);
    }
    if (replacement || modelDiff || ports.length > 0) plans.push({ plc, master, modelDiff, ports });

    if (replacement || modelDiff?.fixed) {
      changes.masters.push({
        plcId: plc.id,
        ...(replacement ? { ip: normalizeIp(master.ip) } : {}),
        ...(modelDiff?.fixed ? { masterTypeId: typeId! } : {}),
      });
    }
    for (const { busNo, motors, axes, change: { change, at }, modelDiffs } of ports) {
      if (change !== 0) {
        changes.ports.push({
          plcId: plc.id, busNo, at,
          add: axes.slice(at, at + Math.max(0, change)).map((axis) => resolveProductModelByGourdNo(axis.gourdNo)),
          remove: motors.slice(at, at + Math.max(0, -change)).map((motor) => motor.id),
        });
      }
      for (const { axis, fixable, fixed } of modelDiffs) {
        if (!fixed) continue;
        fixedGroups += 1;
        changes.motorModels.push(...fixable.map((motorId) => ({ motorId, productModel: axis.productModel! })));
      }
    }
  }

  return {
    newMasters, masters: plans, missing, matchedMotors, changes,
    count: changes.newMasters.length + changes.ports.length + fixedGroups +
      changes.masters.reduce((sum, { ip, masterTypeId }) => sum + (ip ? 1 : 0) + (masterTypeId ? 1 : 0), 0),
  };
};

/** 按扫描结果一次改完工程：删除、改型号、接入电机，再替换和新增主控 */
export const applyScanChangesToSetup = (
  state: WizardSetupState,
  changes: ScanChanges,
  createParams: (productModel: string) => Motor["params"],
): WizardSetupState => {
  const newMotorCount = changes.ports.reduce((sum, { add }) => sum + add.length, 0) +
    changes.newMasters.reduce((sum, { axes }) => sum + axes.length, 0);
  const ids = allocateSetupEntityIdsInProject(
    toSetupEntityIdSource(state), changes.newMasters.length + newMotorCount,
  );
  let nextId = 0;
  const createMotor = (plcId: number, busNo: BusNo, productModel: string): Motor => ({
    id: ids[nextId++]!,
    productModel,
    plcId,
    busNo,
    axisType: 0,
    nodeAddress: null,
    discoveryId: null,
    selected: true,
    controlledObjectId: null,
    axisKey: null,
    params: createParams(productModel),
  });

  const removed = new Set(changes.ports.flatMap(({ remove }) => remove));
  const models = new Map(changes.motorModels.map(({ motorId, productModel }) => [motorId, productModel]));
  let motors = state.motors.filter((motor) => !removed.has(motor.id)).map((motor) => {
    const productModel = models.get(motor.id);
    return productModel ? { ...motor, productModel, params: createParams(productModel) } : motor;
  });
  for (const { plcId, busNo, at, add } of changes.ports) {
    if (add.length === 0) continue;
    const created = add.map((productModel) => createMotor(plcId, busNo, productModel));
    const next = motors.filter((motor) => motor.plcId === plcId && motor.busNo === busNo)[at];
    if (next) motors.splice(motors.indexOf(next), 0, ...created);
    else motors = insertMotorsAtBusEnd(motors, plcId, busNo, created);
  }

  const patches = new Map(changes.masters.map(({ plcId, ...patch }) => [plcId, patch]));
  const plcs = state.plcs.map((plc) => {
    const patch = patches.get(plc.id);
    return patch ? { ...plc, ...patch } : plc;
  });
  for (const { ip, plcModel, axes } of changes.newMasters) {
    const id = ids[nextId++]!;
    plcs.push({ id, ip, masterTypeId: resolveMasterTypeIdByPlcModel(plcModel), status: "offline" });
    motors.push(...axes.map((axis) => createMotor(id, axis.busNo, resolveProductModelByGourdNo(axis.gourdNo))));
  }
  return { ...state, plcs, motors };
};
