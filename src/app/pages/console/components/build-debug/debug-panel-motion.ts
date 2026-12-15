import { useEffect, useMemo, useState } from "react";
import { usePanelMotionTarget } from "@/app/panel/panel-motion";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { useProjectStore } from "../../hooks/use-project-store";
import { useBuildDebug } from "./build-debug-context";
import { debugSpeedDisplayUnit, formatDebugDisplayValue } from "./build-debug-display";
import { evaluateMotorAlarms } from "./build-debug-logic";
import { fetchDebugPanelSpeed } from "./build-debug-native";

type Options = {
  ids: number[];
  selection: string;
  plcSession: symbol | null;
  panelSession: number;
  rangeProtect: boolean;
  available: boolean;
};

const noImbalance = new Set<number>();

/** 实轴只接受 P。每次换目标、重连或调参后必须重新取得同一组实轴的实际速度上限。 */
export function useDebugPanelMotion({ ids, selection, plcSession, panelSession, rangeProtect, available }: Options) {
  const { findMotor } = useProjectStore();
  const { armed, telemetryOf, isMotorSelectable, imbalancedInObject } = useBuildDebug();
  const display = useSessionDisplayLengthUnit();
  const axisType = ids.length ? findMotor(ids[0])?.axisType : undefined;
  const imbalances = new Map<number, ReadonlySet<number>>();
  let running = false;
  const ready = available && armed && plcSession !== null && axisType !== undefined && ids.every(id => {
    const motor = findMotor(id);
    if (!motor || motor.axisType !== axisType || !isMotorSelectable(id)) return false;
    const state = telemetryOf(id);
    if (state.status !== "idle" && state.status !== "moving") return false;
    const objectId = motor.controlledObjectId;
    if (objectId != null && !imbalances.has(objectId)) imbalances.set(objectId, imbalancedInObject(objectId));
    const imbalanced = objectId == null ? noImbalance : imbalances.get(objectId)!;
    if (evaluateMotorAlarms(state, imbalanced, id).any) return false;
    if (state.status === "moving") running = true;
    return true;
  });

  // 遥测每帧刷新。相同目标只读一次参数，丢弃换组后才返回的旧值。
  const deviceKey = ids.join(",");
  const request = useMemo(() => ready ? {
    ids: deviceKey.split(",").map(Number),
    key: `motor/${selection}/${panelSession}/${axisType}/${deviceKey}`,
  } : null, [ready, selection, panelSession, plcSession, axisType, deviceKey]);
  const [confirmed, setConfirmed] = useState<{ request: typeof request; speed: number } | null>(null);
  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    void fetchDebugPanelSpeed(request.ids).then(speed => {
      if (!cancelled && speed !== null) setConfirmed({ request, speed });
    }).catch(() => { /* 无有效回读时保持摇杆不可用。 */ });
    return () => { cancelled = true; };
  }, [request]);

  const speed = confirmed?.request === request ? confirmed.speed : null;
  const limit = speed === null ? "" : axisType === 1 ? `${speed} °/s` :
    `${formatDebugDisplayValue(speed, display, 1)} ${debugSpeedDisplayUnit(display)}`;
  usePanelMotionTarget(!request || speed === null ? null : {
    kind: "motor",
    key: `${request.key}/${rangeProtect}/${speed}`,
    rangeProtect,
    axes: [{
      label: `${ids.length} 台实轴`,
      detail: `上限 ${limit}`,
      ids: request.ids,
      maxSpeed: speed,
      accelSeconds: 0,
      running,
    }, null, null],
  });
}
