import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { panelJogSpeedLimit, type PanelJogDeviceParams } from "@shared/panel/jog";
import { getManualHoldIds, subscribeManualHolds } from "@/app/hot-standby/manual-hold-registry";
import { usePanelMotionTarget } from "@/app/panel/panel-motion";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { motorJogClearance } from "../../hooks/jog-clearance";
import { useProjectStore } from "../../hooks/use-project-store";
import { useBuildDebug } from "./build-debug-context";
import { debugSpeedDisplayUnit, formatDebugDisplayValue } from "./build-debug-display";
import { evaluateMotorAlarms } from "./build-debug-logic";
import { fetchDebugPanelSpeeds } from "./build-debug-native";
import { motorAxisDirection, motorSpeedLimit, type MotorJogParams } from "./debug-jog-params";

type Options = {
  ids: number[];
  selection: string;
  /** 所选实轴所在主控的会话，见 DeviceSessions.keyOf */
  plcSession: string | null;
  panelSession: number;
  rangeProtect: boolean;
  available: boolean;
  customParams?: MotorJogParams | null;
};

const noImbalance = new Set<number>();
const REFRESH_MS = 5000;
const MAX_AGE_MS = 2 * REFRESH_MS;
type ReadRequest = { ids: number[]; key: string };
type Speeds = Awaited<ReturnType<typeof fetchDebugPanelSpeeds>>;
type ReadResult = { request: ReadRequest; speeds: Speeds; at: number };

/** 只在空闲时刷新。按下后立即登记占用，早于电机的运动反馈和起动应答。 */
function useDefaultSpeeds(request: ReadRequest | null, running: boolean) {
  const heldIds = useSyncExternalStore(subscribeManualHolds, getManualHoldIds);
  const busy = running || !!request?.ids.some(id => heldIds.includes(id));
  const pending = useRef<{ request: ReadRequest; task: Promise<Speeds> } | null>(null);
  const [result, setResult] = useState<ReadResult | null>(null);
  const current = result?.request === request ? result : null;

  useEffect(() => {
    if (!request || busy) return;
    let cancelled = false;
    const isIdle = () => !cancelled && !request.ids.some(id => getManualHoldIds().includes(id));
    const refresh = async () => {
      if (!isIdle()) return;
      // 上次回读尚未结束时复用同一个请求，切换目标或主控会话后绝不复用。
      if (pending.current?.request !== request) {
        pending.current = { request, task: fetchDebugPanelSpeeds(request.ids).catch(() => null) };
      }
      const call = pending.current;
      const speeds = await call.task;
      if (pending.current === call) pending.current = null;
      if (isIdle()) setResult({ request, speeds, at: Date.now() });
    };

    const age = current ? Date.now() - current.at : Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    if (age >= REFRESH_MS) void refresh();
    else timer = setTimeout(refresh, REFRESH_MS - age);
    // 回读较慢时仍可用上次有效值，达到有效期则撤销目标，不排队等待起动。
    if (current?.speeds) expiry = setTimeout(() => {
      if (isIdle()) setResult(latest => latest === current ? null : latest);
    }, Math.max(0, MAX_AGE_MS - age));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(expiry);
    };
  }, [request, busy, current]);

  return current && (busy || Date.now() - current.at < MAX_AGE_MS) ? current.speeds : undefined;
}

/** 实轴只接受 P。每次换目标、重连或调参后必须重新取得同一组实轴的实际速度上限。 */
export function useDebugPanelMotion({
  ids, selection, plcSession, panelSession, rangeProtect, available, customParams,
}: Options): string | null {
  const { findMotor } = useProjectStore();
  const { armed, telemetryOf, isMotorSelectable, imbalancedInObject } = useBuildDebug();
  const display = useSessionDisplayLengthUnit();
  const axisType = ids.length ? findMotor(ids[0])?.axisType : undefined;
  const imbalances = new Map<number, ReadonlySet<number>>();
  const motorDirections: Record<number, 0 | 1> = {};
  const limits = new Map<number, number>();
  let running = false;
  const ready = available && armed && plcSession !== null && axisType !== undefined && ids.every(id => {
    const motor = findMotor(id);
    if (!motor || motor.axisType !== axisType || !isMotorSelectable(id)) return false;
    const direction = motorAxisDirection(motor);
    const limit = motorSpeedLimit(motor);
    if (direction === null || limit === 0 || (customParams && !limit)) return false;
    motorDirections[id] = direction;
    if (limit !== undefined) limits.set(id, limit);
    const state = telemetryOf(id);
    if (state.status !== "idle" && state.status !== "moving") return false;
    const objectId = motor.controlledObjectId;
    if (objectId != null && !imbalances.has(objectId)) imbalances.set(objectId, imbalancedInObject(objectId));
    const imbalanced = objectId == null ? noImbalance : imbalances.get(objectId)!;
    if (evaluateMotorAlarms(state, imbalanced, id).any) return false;
    if (state.status === "moving") running = true;
    return true;
  });

  // 请求对象也是本次选择的标识。切换自定义档、打开调参、重连都会让旧回包失效。
  const deviceKey = ids.join(",");
  const custom = !!customParams;
  const request = useMemo(() => ready ? {
    ids: deviceKey.split(",").map(Number),
    key: `motor/${selection}/${panelSession}/${plcSession}/${axisType}/${deviceKey}/${custom}`,
  } : null, [ready, selection, panelSession, plcSession, axisType, deviceKey, custom]);
  const speeds = useDefaultSpeeds(custom ? null : request, running);

  const deviceParams: Record<number, PanelJogDeviceParams[number]> = {};
  const valid = request && ids.every(id => {
    const limit = limits.get(id) ?? Infinity;
    if (customParams) {
      const { velocity, acceleration } = customParams;
      if (!velocity || panelJogSpeedLimit(velocity) !== velocity || velocity > limit ||
          !Number.isInteger(acceleration) || acceleration <= 0 || acceleration > 65535) return false;
      deviceParams[id] = { maxSpeed: velocity, accelSeconds: 0, acceleration };
    } else {
      const speed = speeds?.get(id);
      if (!speed) return false;
      deviceParams[id] = { maxSpeed: Math.min(limit, speed), accelSeconds: 0 };
    }
    return true;
  });
  const values = Object.values(deviceParams).map(device => device.maxSpeed);
  const maxSpeed = valid ? Math.max(...values) : 0;
  const limit = axisType === 1 ? `${maxSpeed} °/s` :
    `${formatDebugDisplayValue(maxSpeed, display, 1)} ${debugSpeedDisplayUnit(display)}`;
  usePanelMotionTarget(!request || !valid ? null : {
    kind: "motor",
    key: `${request.key}/${rangeProtect}`,
    rangeProtect,
    axes: [{
      label: `${ids.length} 台实轴`,
      detail: values.every(value => value === maxSpeed) ? `上限 ${limit}` : "各轴默认速度",
      ids: request.ids,
      motorDirections,
      deviceParams,
      maxSpeed,
      accelSeconds: 0,
      running,
      clear: () => motorJogClearance(request.ids, running),
    }, null, null],
  });
  if (!request || custom || valid) return null;
  return speeds === null ? "点动速度读取失败，自动重试" : "读取点动速度中";
}
