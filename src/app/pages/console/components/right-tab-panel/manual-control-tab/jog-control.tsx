import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDisplayDocument } from "@/app/display/display-document";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/app/components/ui/checkbox";
import { Slider } from "@/app/components/ui/slider";
import { NumericInput } from "@/app/components/ics/numeric-input";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { formatLengthFamily } from "@/app/project/display-length-units";
import { useProject } from "@/app/project/use-project";
import { useProjectDocument } from "@/app/project/use-project-document";
import { usePanelMotionTarget } from "@/app/panel/panel-motion";
import {
  DEFAULT_MANUAL_JOG,
  DIMENSION_KEY_TO_VIRTUAL_AXIS,
  normalizeManualJog,
} from "@/app/project/manual-jog";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import { resolveJogAxisMaxVelocity } from "@/app/project/virtual-axis-max-velocity";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import type { DimensionDescriptor } from "../../monitor-grid/monitor-data";
import { useSelection } from "../../../hooks/use-selection";
import { useControlledObjects } from "../../../hooks/use-controlled-objects";
import { useProjectStore } from "../../../hooks/use-project-store";
import { useOptionalGoReady } from "../../../hooks/go-ready-provider";
import { buildJogModelItems, sendJogModel } from "../../../hooks/manual-commands";
import { endScreenJog, tryStartScreenJog } from "../../../hooks/jog-start-throttle";
import {
  useViewportJogTarget,
  VIRTUAL_AXIS_JOG_KEYS,
  type ViewportJogTarget,
} from "../../../hooks/viewport-jog-keys";
import { virtualAxisLabel } from "../../action-builder/virtual-axis-edit";
import { dimensionAxis } from "./shared-dimensions";
import { manualPanelTarget } from "./manual-panel-target";

type JogControlProps = {
  dimensions: DimensionDescriptor[];
  motionDisplay?: ReactNode;
  /** 禁用点动按钮 */
  disabled?: boolean;
  /** 禁用默认速度、速度、加减速时间设置 */
  settingsDisabled?: boolean;
  /** 点动这些物体；不传时跟随全局选择 */
  objectIds?: readonly number[];
  /** 动作页维度输入正在写编排位姿，实体控件不能随手改动位姿或其绑定。 */
  editingPose?: boolean;
};

type AxisJogParams = {
  velocity: number;
  accelDecelTime: number;
};

type JogHoldSnapshot = {
  pointerId: number;
  deviceIds: number[];
  dimKey: string;
  useDefaultSpeed: boolean;
  velocity: number;
  accelDecelTime: number;
};

const isAngleAxis = (unit: string): boolean => unit.includes("°");

const speedUnit = (unit: string): string => `${unit}/s`;

const velocityRangeFallback = (unit: string): { min: number; max: number } =>
  isAngleAxis(unit) ? { min: 0, max: 30 } : { min: 0, max: 200 };

const axisOfKey = (dimKey: string): VirtualAxisId => DIMENSION_KEY_TO_VIRTUAL_AXIS[dimKey] ?? "v1";

const axisFor = (dim: DimensionDescriptor): VirtualAxisId => axisOfKey(dim.key);

/** 3D 视图里按键点动不占指针，用这个 id 和按钮的按住区分 */
const KEY_HOLD_POINTER_ID = -1;

type JogButtonsProps = {
  dimKey: string;
  disabled: boolean;
  onJogStart: (dimKey: string, dir: 1 | -1, pointerId: number) => void;
  onJogStop: (dimKey: string, pointerId: number) => void;
};

const jogButtonClass =
  "inline-flex h-9 flex-1 items-center justify-center rounded-sm text-background bg-foreground hover:bg-foreground/80 disabled:pointer-events-none disabled:opacity-40";

const JogButtons = ({ dimKey, disabled, onJogStart, onJogStop }: JogButtonsProps) => (
  <div className="flex min-w-0 flex-1 gap-2">
    <button
      type="button"
      aria-label="负向点动"
      onPointerDown={(event) => { if (event.button === 0) onJogStart(dimKey, -1, event.pointerId); }}
      onPointerUp={(event) => onJogStop(dimKey, event.pointerId)}
      onPointerCancel={(event) => onJogStop(dimKey, event.pointerId)}
      onPointerLeave={(event) => onJogStop(dimKey, event.pointerId)}
      onLostPointerCapture={(event) => onJogStop(dimKey, event.pointerId)}
      disabled={disabled}
      className={jogButtonClass}
    >
      <ChevronLeft className="h-5 w-5" aria-hidden />
    </button>
    <button
      type="button"
      aria-label="正向点动"
      onPointerDown={(event) => { if (event.button === 0) onJogStart(dimKey, 1, event.pointerId); }}
      onPointerUp={(event) => onJogStop(dimKey, event.pointerId)}
      onPointerCancel={(event) => onJogStop(dimKey, event.pointerId)}
      onPointerLeave={(event) => onJogStop(dimKey, event.pointerId)}
      onLostPointerCapture={(event) => onJogStop(dimKey, event.pointerId)}
      disabled={disabled}
      className={jogButtonClass}
    >
      <ChevronRight className="h-5 w-5" aria-hidden />
    </button>
  </div>
);

export const JogControl = ({
  dimensions,
  motionDisplay,
  disabled = false,
  settingsDisabled = false,
  objectIds,
  editingPose = false,
}: JogControlProps) => {
  const { persistManualJog, currentProject } = useProject();
  const hostDocument = useDisplayDocument();
  const document = useProjectDocument();
  const dimensionKey = dimensions.map((dim) => dim.key).join(",");

  const manualJog = useMemo(
    () => normalizeManualJog(document?.setup.manualJog),
    [document?.setup.manualJog],
  );

  const buildDraft = useCallback((): Record<string, AxisJogParams> => {
    const next: Record<string, AxisJogParams> = {};
    for (const dim of dimensions) {
      const axis = axisFor(dim);
      next[dim.key] = manualJog[axis] ?? DEFAULT_MANUAL_JOG[axis]!;
    }
    return next;
  }, [dimensions, manualJog]);

  const [draft, setDraft] = useState<Record<string, AxisJogParams>>(buildDraft);
  const [useDefaultSpeed, setUseDefaultSpeed] = useState(true);

  const { selectedId, multiSelectedIds } = useSelection();
  const { getById } = useControlledObjects();
  const { objects, motors } = useProjectStore();
  const display = useSessionDisplayLengthUnit();
  const jogHoldRef = useRef<JogHoldSnapshot | null>(null);

  const selectedIds =
    objectIds ??
    (multiSelectedIds.length > 0 ? multiSelectedIds : selectedId != null ? [selectedId] : []);
  const snapshots = selectedIds.flatMap((id) => {
    const snapshot = getById(id);
    return snapshot ? [snapshot] : [];
  });
  /** 点动某根虚轴只发给有这根虚轴的物体，没有它的物体不动 */
  const deviceIdsForAxis = (axis: VirtualAxisId): number[] =>
    snapshots
      .filter((snapshot) => snapshot.descriptor.dimensions.some((dim) => dimensionAxis(dim) === axis))
      .map((snapshot) => snapshot.descriptor.id);
  const selectedObjects = selectedIds
    .map((id) => objects.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => item != null);

  // 实体按幅度调速，默认档也必须使用明确的项目参数，不能用速度 0 请求主控默认值。
  const goReady = useOptionalGoReady();
  usePanelMotionTarget(disabled || !currentProject || !goReady ? null : manualPanelTarget({
    projectId: currentProject.id, selectedIds, snapshots, objects: selectedObjects, motors,
    dimensions, editingPose, entries: goReady.state.entries, arm: goReady.arm, cancel: goReady.cancel,
    params: (dim) => {
      const axis = axisFor(dim);
      return (!useDefaultSpeed && draft[dim.key]) || manualJog[axis] || DEFAULT_MANUAL_JOG[axis]!;
    },
  }));

  const stopHoldingJog = useCallback(() => {
    const snapshot = jogHoldRef.current;
    if (!snapshot) return;
    jogHoldRef.current = null;
    endScreenJog();
    void sendJogModel(
      buildJogModelItems({
        deviceIds: snapshot.deviceIds,
        dimKey: snapshot.dimKey,
        dir: 0,
        useDefaultSpeed: snapshot.useDefaultSpeed,
        velocity: snapshot.velocity,
        accelDecelTime: snapshot.accelDecelTime,
      }),
    );
  }, []);

  /** 返回是否起动了点动 */
  const handleJogStart = (dimKey: string, dir: 1 | -1, pointerId: number): boolean => {
    if (disabled || jogHoldRef.current) return false;
    const dim = dimensions.find((item) => item.key === dimKey);
    if (!dim) return false;
    const params = draft[dimKey] ?? DEFAULT_MANUAL_JOG[axisFor(dim)]!;
    const snapshot: JogHoldSnapshot = {
      pointerId,
      deviceIds: deviceIdsForAxis(axisFor(dim)),
      dimKey,
      useDefaultSpeed,
      velocity: params.velocity,
      accelDecelTime: params.accelDecelTime,
    };
    const items = buildJogModelItems({ ...snapshot, dir });
    if (items.length === 0 || !tryStartScreenJog()) return false;
    jogHoldRef.current = snapshot;
    void sendJogModel(items);
    return true;
  };

  const handleJogStop = (dimKey: string, pointerId: number) => {
    if (jogHoldRef.current?.dimKey !== dimKey || jogHoldRef.current.pointerId !== pointerId) return;
    stopHoldingJog();
  };

  // 3D 视图有焦点时按键点动：每根虚轴一对键，起停和按住屏幕上的按钮一样；换了物体就停
  const keyJogRef = useRef({ start: handleJogStart, stop: handleJogStop });
  keyJogRef.current = { start: handleJogStart, stop: handleJogStop };
  const selectionKey = selectedIds.join(",");
  const keyJogTarget = useMemo((): ViewportJogTarget | null => {
    if (disabled) return null;
    const target: ViewportJogTarget = {};
    for (const dimKey of dimensionKey.split(",").filter(Boolean)) {
      const keys = VIRTUAL_AXIS_JOG_KEYS[axisOfKey(dimKey)];
      for (const [key, dir] of [[keys.positive, 1], [keys.negative, -1]] as const) {
        target[key] ??= () =>
          keyJogRef.current.start(dimKey, dir, KEY_HOLD_POINTER_ID)
            ? () => keyJogRef.current.stop(dimKey, KEY_HOLD_POINTER_ID)
            : null;
      }
    }
    return target;
  }, [disabled, dimensionKey, selectionKey]);
  useViewportJogTarget(keyJogTarget);

  useEffect(() => {
    const onBlurOrHide = () => stopHoldingJog();
    const host = hostDocument.defaultView;
    host?.addEventListener("blur", onBlurOrHide);
    host?.addEventListener("pagehide", onBlurOrHide);
    const onVisibilityChange = () => {
      if (hostDocument.visibilityState === "hidden") onBlurOrHide();
    };
    hostDocument.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      host?.removeEventListener("blur", onBlurOrHide);
      host?.removeEventListener("pagehide", onBlurOrHide);
      hostDocument.removeEventListener("visibilitychange", onVisibilityChange);
      stopHoldingJog();
    };
  }, [hostDocument, stopHoldingJog]);

  // 点动中物体变为不可操作（如离线）时按钮会被禁用、收不到松开，主动停下
  useEffect(() => {
    if (disabled) stopHoldingJog();
  }, [disabled, stopHoldingJog]);

  useEffect(() => {
    setDraft(buildDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimensionKey, manualJog]);

  const commit = useCallback(
    async (next: Record<string, AxisJogParams>) => {
      const jog = normalizeManualJog(document?.setup.manualJog);
      for (const dim of dimensions) {
        jog[axisFor(dim)] = next[dim.key];
      }
      try {
        await persistManualJog(jog);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "点动参数保存失败");
      }
    },
    [dimensions, document?.setup.manualJog, persistManualJog],
  );

  return (
    <div data-guide="console-controlled-object-jog" role="group" aria-label="点动控制" className="px-3">
      <div className="rounded-md overflow-hidden">
        <div className="flex h-9 items-center justify-between bg-muted px-3">
          <span>点动控制</span>
          <Checkbox
            checked={useDefaultSpeed}
            disabled={settingsDisabled}
            onCheckedChange={(checked) => setUseDefaultSpeed(checked === true)}
          >
            默认速度
          </Checkbox>
        </div>
        <div className="bg-background px-3 py-1 empty:hidden">
          {motionDisplay}
          {dimensions.length > 0 && <div>
            {dimensions.map((dim) => {
              const axisLabel = virtualAxisLabel(axisFor(dim));
              const value = draft[dim.key] ?? DEFAULT_MANUAL_JOG[axisFor(dim)]!;
              const jogMax = resolveJogAxisMaxVelocity(
                axisFor(dim),
                selectedObjects.map((item) => ({
                  id: item.id,
                  enabledVirtualAxes: ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[item.controlType],
                  motionParams: item.motionParams,
                })),
                motors,
              );
              const fallback = velocityRangeFallback(dim.unit);
              const range = {
                min: 0,
                max: jogMax ?? fallback.max,
              };
              const displayVelocity = Math.min(value.velocity, range.max);
              return (
                <div
                  key={dim.key}
                  className="space-y-2  border-b-3 border-card-muted py-2 last:border-b-0"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-28 shrink-0 text-body-sm text-foreground">
                      {axisLabel} {dim.label}
                    </span>
                    <JogButtons
                      dimKey={dim.key}
                      disabled={disabled}
                      onJogStart={handleJogStart}
                      onJogStop={handleJogStop}
                    />
                  </div>
                  {!useDefaultSpeed ? (
                    <>
                      <div className="flex items-center gap-1">
                        <span className="w-6 shrink-0 text-body-sm text-muted-foreground">速度</span>
                        <Slider
                          value={[displayVelocity]}
                          min={range.min}
                          max={range.max}
                          step={1}
                          disabled={settingsDisabled}
                          aria-label={`${axisLabel} ${dim.label} 速度`}
                          className="flex-1"
                          onValueChange={(next) =>
                            setDraft((prev) => ({
                              ...prev,
                              [dim.key]: { ...prev[dim.key]!, velocity: next[0] ?? range.min },
                            }))
                          }
                          onValueCommit={(next) => {
                            const nextDraft = {
                              ...draft,
                              [dim.key]: { ...draft[dim.key]!, velocity: next[0] ?? range.min },
                            };
                            setDraft(nextDraft);
                            void commit(nextDraft);
                          }}
                        />
                        <span className="w-20 shrink-0 text-right font-mono text-mono-sm tabular-nums text-muted-foreground">
                          {dim.mixed
                            ? `${displayVelocity} --`
                            : formatLengthFamily(displayVelocity, speedUnit(dim.unit), display, {
                                canonicalPrecision: 1,
                              })}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="w-20 shrink-0 text-body-sm text-muted-foreground">加减速时间</span>
                        <NumericInput
                          value={value.accelDecelTime}
                          min={0}
                          step={0.5}
                          precision={1}
                          unit="s"
                          disabled={settingsDisabled}
                          aria-label={`${axisLabel} ${dim.label} 加减速时间`}
                          onChange={(next) =>
                            setDraft((prev) => ({
                              ...prev,
                              [dim.key]: { ...prev[dim.key]!, accelDecelTime: next },
                            }))
                          }
                          onCommit={(next) => {
                            const nextDraft = {
                              ...draft,
                              [dim.key]: { ...draft[dim.key]!, accelDecelTime: next },
                            };
                            setDraft(nextDraft);
                            void commit(nextDraft);
                          }}
                          className="w-28"
                        />
                      </div>
                    </>
                  ) : null}
                  {dim.mixed && (
                    <p className="text-body-sm text-warning">单位不一致，按 mm 处理</p>
                  )}
                </div>
              );
            })}
          </div>}
        </div>
      </div>
    </div>
  );
};
