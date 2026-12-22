import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/app/components/ui/utils";
import { formatMotorDisplayName } from "@/app/pages/console/hooks/motor-mid";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import { useViz3DContext } from "@/app/pages/console/3d/Viz3DProvider";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { evaluateMotorAlarms } from "./build-debug-logic";
import { useBuildDebugOptional } from "@/app/pages/console/components/build-debug/build-debug-context";
import { motorStatusDotClass } from "./motor-status-badge";
import type { BuildDebugInspection } from "./use-build-inspection";
import { POSITION_READOUT, formatDebugPositionReadout } from "./debug-readout";

type ScreenAnchor = {
  motorId: string;
  objectId: string;
  x: number;
  y: number;
  visible: boolean;
};

const CLUSTER_PX = 36;
const CAMERA_AGGREGATE_DIST = 28;

/** 同物体吊点在屏幕上过近时聚合为「N 轴」 */
const shouldAggregateObject = (anchors: ScreenAnchor[], cameraDist: number | null): boolean => {
  if (anchors.length < 2) return false;
  if (cameraDist !== null && cameraDist > CAMERA_AGGREGATE_DIST) return true;
  for (let i = 0; i < anchors.length; i += 1) {
    for (let j = i + 1; j < anchors.length; j += 1) {
      const dx = anchors[i]!.x - anchors[j]!.x;
      const dy = anchors[i]!.y - anchors[j]!.y;
      if (Math.hypot(dx, dy) < CLUSTER_PX) return true;
    }
  }
  return false;
};

/** 单屏徽章只展示读数；三屏可从徽章查看轴属性，不改变调试目标。 */
export const MotorTelemetryOverlay = ({ inspection }: { inspection?: BuildDebugInspection } = {}) => {
  const engine = useViz3DContext();
  const buildDebug = useBuildDebugOptional();
  const displayUnit = useSessionDisplayLengthUnit();
  const { findMotor, motors } = useProjectStore();
  const hostRef = useRef<HTMLDivElement>(null);
  const [anchors, setAnchors] = useState<ScreenAnchor[]>([]);
  const [cameraDist, setCameraDist] = useState<number | null>(null);

  const armed = buildDebug?.armed ?? false;

  useEffect(() => {
    if (!armed) {
      setAnchors([]);
      return;
    }
    let raf = 0;
    const tick = () => {
      const host = hostRef.current;
      if (host) {
        const { clientWidth, clientHeight } = host;
        setAnchors(engine.getBoundHoistScreenPositions(clientWidth, clientHeight));
        // 徽章画在标签格（主透视格），聚合距离按那一格的相机算
        const pose = engine.getPose(engine.getLabelCellId());
        if (pose) {
          const dx = pose.position.x - pose.target.x;
          const dy = pose.position.y - pose.target.y;
          const dz = pose.position.z - pose.target.z;
          setCameraDist(Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [armed, engine]);

  const byObject = useMemo(() => {
    const map = new Map<string, ScreenAnchor[]>();
    for (const a of anchors) {
      if (!a.visible) continue;
      const list = map.get(a.objectId) ?? [];
      list.push(a);
      map.set(a.objectId, list);
    }
    return map;
  }, [anchors]);

  if (!buildDebug || !armed) return null;

  const {
    primaryMotorId,
    selectedMotorIds,
    telemetryOf,
    displayPositionOf,
    imbalancedInObject,
    isMotorOnline,
  } = buildDebug;

  const badges: Array<
    | { kind: "motor"; anchor: ScreenAnchor }
    | { kind: "cluster"; objectId: string; x: number; y: number; count: number }
  > = [];

  for (const [objectId, list] of byObject) {
    const aggregate = shouldAggregateObject(list, cameraDist);
    if (aggregate) {
      const x = list.reduce((s, a) => s + a.x, 0) / list.length;
      const y = list.reduce((s, a) => s + a.y, 0) / list.length;
      badges.push({ kind: "cluster", objectId, x, y, count: list.length });
      continue;
    }
    for (const anchor of list) {
      badges.push({ kind: "motor", anchor });
    }
  }

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
      {badges.map((item) => {
        if (item.kind === "cluster") {
          return (
            <div
              key={`cluster-${item.objectId}`}
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-card px-2 py-1 font-mono text-mono-sm text-foreground shadow-sm"
              style={{ left: item.x, top: item.y }}
            >
              {item.count} 轴
            </div>
          );
        }

        const { anchor } = item;
        const motorId = Number(anchor.motorId);
        const objectId = Number(anchor.objectId);
        const motor = findMotor(motorId);
        const telemetry = telemetryOf(motorId);
        const alarms = evaluateMotorAlarms(
          telemetry,
          imbalancedInObject(objectId),
          motorId,
        );
        const primary = primaryMotorId === motorId;
        const selected = selectedMotorIds.has(motorId);
        const online = isMotorOnline(motorId);
        const inspected = inspection?.focus?.kind === "motor" && inspection.focus.id === motorId;
        const name = motor ? formatMotorDisplayName(motors, motor) : "?";

        return (
          <div
            key={anchor.motorId}
            data-motor-badge={anchor.motorId}
            className={cn(
              "absolute flex w-max -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md bg-card/95 px-1.5 py-0.5 font-mono text-mono-sm tabular-nums shadow-sm",
              online ? "" : "opacity-50",
              inspected && "bg-primary text-primary-foreground",
              primary
                ? "ring-2 ring-primary"
                : selected
                  ? "ring-2 ring-primary/60"
                  : alarms.any && online
                    ? "ring-1 ring-warning"
                    : "",
            )}
            style={{ left: anchor.x, top: anchor.y }}
          >
            <span className="flex items-center gap-1">
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  online ? motorStatusDotClass(telemetry.status) : motorStatusDotClass("powerOff"),
                )}
                aria-hidden
              />
              <span className={inspected ? "text-primary-foreground" : "text-foreground"}>
                {name}
              </span>
            </span>
            {online ? (
              <span className={inspected ? "text-primary-foreground" : "text-foreground"} title={POSITION_READOUT.label}>
                {formatDebugPositionReadout(displayPositionOf(motorId), displayUnit)}
              </span>
            ) : (
              <span className={inspected ? "text-primary-foreground" : "text-muted-foreground"}>离线</span>
            )}
            {inspection && motor && (
              <button type="button" aria-label={`查看${name}属性`} aria-pressed={inspected}
                className="pointer-events-auto absolute inset-0 rounded-md hover:ring-1 hover:ring-primary focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => inspection.inspect({ kind: "motor", id: motorId })} />
            )}
          </div>
        );
      })}
    </div>
  );
};
