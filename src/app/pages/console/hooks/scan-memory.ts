import type { WizardSetupState } from "@/app/project/setup-persist";
import { normalizeIp } from "./plc-online";
import type { ScannedMaster } from "./plc-runtime-types";
import { NO_SCAN_CHOICES, planScan, portKey, type ModelDiff, type ScanPlan } from "./scan-changes";

const STORAGE_PREFIX = "console.devices.scan.seen.";

/**
 * 操作员看过、留着没动的差异：没变就不再弹出扫描结果。只记在本机，按工程分开。
 * 没扫到的不记，每次都要提醒。
 */
export type SeenScan = {
  /** 不加入的主控（IP） */
  masters: string[];
  /** 每个从站口不加入的电机台数，键见 portKey */
  motors: Record<string, number>;
  /** 没改的型号差异：主控按 id，电机按 portKey */
  models: Record<string, string>;
};

const NOTHING: SeenScan = { masters: [], motors: {}, models: {} };

const entriesOf = <T,>(value: unknown, isValid: (item: unknown) => item is T): Record<string, T> =>
  Object.fromEntries(Object.entries(value ?? {}).filter((entry): entry is [string, T] => isValid(entry[1])));

export const readSeenScan = (projectId: string): SeenScan => {
  try {
    const data = JSON.parse(window.localStorage.getItem(STORAGE_PREFIX + projectId) ?? "null") as Partial<SeenScan> | null;
    return {
      masters: Array.isArray(data?.masters) ? data.masters.filter((ip) => typeof ip === "string") : [],
      motors: entriesOf(data?.motors, (item) => typeof item === "number"),
      models: entriesOf(data?.models, (item) => typeof item === "string"),
    };
  } catch {
    return NOTHING;
  }
};

export const writeSeenScan = (projectId: string, seen: SeenScan) => {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + projectId, JSON.stringify(seen));
  } catch {
    // 写不进去只是下次扫描再弹一次
  }
};

/** 哪几台、实际是什么型号；换了电机就会变 */
const modelSignature = (diffs: readonly ModelDiff[]) =>
  diffs.map(({ axis, motors }) => `${axis.gourdNo}:${motors.map(({ index }) => index).join(",")}`).join(";");

/**
 * 关掉扫描结果或应用之后，记下留着没动的。没扫到的主控保留上次记的。
 * addedPlcIds 是刚加入的新主控 id；没应用就关掉时传 null，算什么都没做。
 */
export const rememberSeen = (
  previous: SeenScan, plan: ScanPlan, addedPlcIds: readonly number[] | null,
): SeenScan => {
  const masters = new Set(previous.masters);
  for (const { master, picked } of plan.newMasters) {
    if (picked) masters.delete(normalizeIp(master.ip));
    else masters.add(normalizeIp(master.ip));
  }
  const motors = { ...previous.motors };
  const models = { ...previous.models };
  const applied = addedPlcIds !== null;
  for (const { plc, master, modelDiff, ports } of plan.masters) {
    if (!master) continue;
    if (modelDiff && !(applied && modelDiff.fixed)) models[plc.id] = String(master.plcModel);
    for (const { busNo, surplus, change, modelDiffs } of ports) {
      const key = portKey(plc.id, busNo);
      const left = surplus - (applied ? Math.max(0, change.change) : 0);
      if (left > 0) motors[key] = left;
      else delete motors[key];
      models[key] = modelSignature(applied ? modelDiffs.filter(({ fixed }) => !fixed) : modelDiffs);
    }
  }
  const added = plan.newMasters.filter(({ picked, replaceId }) => picked && replaceId === null);
  addedPlcIds?.forEach((plcId, index) => {
    for (const { busNo, total, count } of added[index]!.ports) {
      if (count < total) motors[portKey(plcId, busNo)] = total - count;
    }
  });
  return { masters: [...masters], motors, models };
};

export type ScanSummary = {
  /** 有没看过的差异，或有没扫到的：要弹出扫描结果 */
  needsDecision: boolean;
  /** 看过、留着没动的 */
  seenMasters: number;
  seenMotors: number;
  seenModels: number;
};

export const summarizeScan = (
  masters: readonly ScannedMaster[],
  setup: Pick<WizardSetupState, "plcs" | "motors">,
  seen: SeenScan,
): ScanSummary => {
  const plan = planScan(masters, setup, NO_SCAN_CHOICES, new Set());
  const seenIps = new Set(seen.masters);
  const seenMasters = plan.newMasters.filter(({ master }) => seenIps.has(normalizeIp(master.ip))).length;
  let needsDecision = seenMasters < plan.newMasters.length;
  let seenMotors = 0;
  let seenModels = 0;
  for (const { plc, master, modelDiff, ports } of plan.masters) {
    if (!master) needsDecision = true;
    if (master && modelDiff) {
      seenModels += 1;
      if (seen.models[plc.id] !== String(master.plcModel)) needsDecision = true;
    }
    for (const { busNo, surplus, modelDiffs } of ports) {
      const key = portKey(plc.id, busNo);
      if (surplus < 0 || surplus > (seen.motors[key] ?? 0)) needsDecision = true;
      if (modelDiffs.length > 0 && seen.models[key] !== modelSignature(modelDiffs)) needsDecision = true;
      seenMotors += Math.max(0, surplus);
      seenModels += modelDiffs.reduce((sum, group) => sum + group.motors.length, 0);
    }
  }
  return { needsDecision, seenMasters, seenMotors, seenModels };
};
