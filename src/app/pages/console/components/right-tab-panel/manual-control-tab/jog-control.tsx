import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDisplayDocument } from "@/app/display/display-document";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, RotateCcw, RotateCw } from "lucide-react";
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
import type { VirtualAxisId, VirtualAxisJogParams } from "@/app/project/project-document-types";
import { isRotaryAxis } from "@/app/project/rotary-travel";
import { PANEL_JOG_MIN_SPEED } from "@shared/panel/jog";
import type { DimensionDescriptor } from "../../monitor-grid/monitor-data";
import { useSelection } from "../../../hooks/use-selection";
import { useControlledObjects } from "../../../hooks/use-controlled-objects";
import { useProjectStore } from "../../../hooks/use-project-store";
import { useOptionalGoReady } from "../../../hooks/go-ready-provider";
import { usePlcSessions } from "../../../hooks/plc-runtime-provider";
import { buildJogModelItems, sendJogModel, type JogModelItem } from "../../../hooks/manual-commands";
import { JOG_READY, jogRefusalReason } from "../../../hooks/jog-clearance";
import {
  endScreenJog,
  JOG_WAIT_LIMIT_MS,
  noteJogReleased,
  onWaitingJogCancelled,
  tryStartScreenJog,
} from "../../../hooks/jog-start-throttle";
import {
  useViewportJogTarget,
  VIRTUAL_AXIS_JOG_KEYS,
  type ViewportJogTarget,
} from "../../../hooks/viewport-jog-keys";
import { virtualAxisLabel } from "../../action-builder/virtual-axis-edit";
import { dimensionAxis } from "./shared-dimensions";
import { manualPanelTarget, modelJogSpeed, modelRunDirectionsOf } from "./manual-panel-target";

type JogControlProps = {
  dimensions: DimensionDescriptor[];
  motionDisplay?: ReactNode;
  /** 按键板的异常和操作提示，放在标题栏 */
  motionNotice?: ReactNode;
  /** 禁用点动按钮 */
  disabled?: boolean;
  /** 不接按键板；不传时跟随 disabled。离线时按钮禁用，摇杆和旋钮仍可调影子 */
  panelDisabled?: boolean;
  /** 按键板没有可操作的对象时的原因 */
  panelReason?: string;
  /** 禁用默认速度、速度、加减速时间设置 */
  settingsDisabled?: boolean;
  /** 点动这些物体；不传时跟随全局选择 */
  objectIds?: readonly number[];
  /** 动作页维度输入正在写编排位姿，实体控件不能随手改动位姿或其绑定。 */
  editingPose?: boolean;
};

/** 按住按钮的指针、按钮上的方向键，或 3D 视图有焦点时的按键点动（不占指针） */
type JogTrigger = number | "ArrowUp" | "ArrowDown" | typeof VIEWPORT_KEY_TRIGGER;

const VIEWPORT_KEY_TRIGGER = "viewport";

type JogHoldSnapshot = {
  trigger: JogTrigger;
  /** 按下时选中的物体：正在回原、GO 的一起停 */
  selectedIds: readonly number[];
  /** 其中有这根虚轴、要点动的 */
  deviceIds: number[];
  dimKey: string;
  useDefaultSpeed: boolean;
  velocity: number;
  accelDecelTime: number;
  items: JogModelItem[];
  /** 已经发出点动；为 false 时还在等回原、GO 停稳，松开就作罢 */
  started: boolean;
};

const speedUnit = (unit: string): string => `${unit}/s`;

const axisOfKey = (dimKey: string): VirtualAxisId => DIMENSION_KEY_TO_VIRTUAL_AXIS[dimKey] ?? "v1";

const axisFor = (dim: DimensionDescriptor): VirtualAxisId => axisOfKey(dim.key);

type JogButtonsProps = {
  dimKey: string;
  /** 所选物体在这根轴上都是转的 */
  turns: boolean;
  disabled: boolean;
  onJogStart: (dimKey: string, dir: 1 | -1, trigger: JogTrigger) => void;
  onJogStop: (dimKey: string, trigger: JogTrigger | "keyboard") => void;
};

const jogButtonClass =
  "inline-flex h-9 flex-1 items-center justify-center rounded-sm text-background bg-foreground hover:bg-foreground/80 disabled:pointer-events-none disabled:opacity-40";

const verticalButtons = [
  { label: "向上点动", Icon: ArrowUp, dir: 1, shortcut: "ArrowUp" },
  { label: "向下点动", Icon: ArrowDown, dir: -1, shortcut: "ArrowDown" },
] as const;
const horizontalButtons = [
  { label: "负向点动", Icon: ChevronLeft, dir: -1, shortcut: undefined },
  { label: "正向点动", Icon: ChevronRight, dir: 1, shortcut: undefined },
] as const;

/** 旋转：不管模型运行方向，「上」都是逆时针（俯视）；偏转数值增大是逆时针 */
const turnButtons = [
  { label: "逆时针点动", Icon: RotateCcw, dir: 1, shortcut: "ArrowUp" },
  { label: "顺时针点动", Icon: RotateCw, dir: -1, shortcut: "ArrowDown" },
] as const;

const JogButtons = ({ dimKey, turns, disabled, onJogStart, onJogStop }: JogButtonsProps) => {
  const vertical = DIMENSION_KEY_TO_VIRTUAL_AXIS[dimKey] === "v1";
  const buttons = turns ? turnButtons : vertical ? verticalButtons : horizontalButtons;
  return (
    <div
      className="flex min-w-0 flex-1 gap-2"
      onKeyDown={(event) => {
        if (!vertical || disabled || event.defaultPrevented || event.nativeEvent.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target !== event.currentTarget.ownerDocument.activeElement) return;
        const button = verticalButtons.find(item => item.shortcut === event.key);
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onJogStart(dimKey, button.dir, button.shortcut);
      }}
      onKeyUp={(event) => {
        if (!vertical || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        event.stopPropagation();
        onJogStop(dimKey, event.key);
      }}
      onBlur={() => onJogStop(dimKey, "keyboard")}
    >
      {buttons.map(({ label, Icon, dir, shortcut }) => (
        <button
          key={label}
          data-hold-to-move
          type="button"
          aria-label={label}
          title={turns ? label : undefined}
          aria-keyshortcuts={vertical ? shortcut : undefined}
          onPointerDown={(event) => { if (event.button === 0) onJogStart(dimKey, dir, event.pointerId); }}
          onPointerUp={(event) => onJogStop(dimKey, event.pointerId)}
          onPointerCancel={(event) => onJogStop(dimKey, event.pointerId)}
          onPointerLeave={(event) => onJogStop(dimKey, event.pointerId)}
          onLostPointerCapture={(event) => onJogStop(dimKey, event.pointerId)}
          disabled={disabled}
          className={jogButtonClass}
        >
          <Icon className="h-5 w-5" aria-hidden />
        </button>
      ))}
    </div>
  );
};

export const JogControl = ({
  dimensions,
  motionDisplay,
  motionNotice,
  disabled = false,
  panelDisabled = disabled,
  panelReason,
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

  const buildDraft = useCallback((): Record<string, VirtualAxisJogParams> => {
    const next: Record<string, VirtualAxisJogParams> = {};
    for (const dim of dimensions) {
      const axis = axisFor(dim);
      next[dim.key] = manualJog[axis] ?? DEFAULT_MANUAL_JOG[axis]!;
    }
    return next;
  }, [dimensions, manualJog]);

  const [draft, setDraft] = useState<Record<string, VirtualAxisJogParams>>(buildDraft);
  const [useDefaultSpeed, setUseDefaultSpeed] = useState(true);

  const { selectedId, multiSelectedIds } = useSelection();
  const { getById } = useControlledObjects();
  const { objects, motors } = useProjectStore();
  const display = useSessionDisplayLengthUnit();
  const jogHoldRef = useRef<JogHoldSnapshot | null>(null);
  const [waitNotice, setWaitNotice] = useState<string | null>(null);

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
  const modelRunDirections = modelRunDirectionsOf(selectedObjects);
  /** 旋转（含有角度范围的单点旋转）和多点摆的偏转 */
  const turnsOn = (axis: VirtualAxisId): boolean => {
    const models = selectedObjects.filter((item) => deviceIdsForAxis(axis).includes(item.id));
    return models.length > 0 && models.every(({ controlType }) =>
      (axis === "v1" && controlType === "singlePointRotation") || isRotaryAxis(controlType, axis));
  };
  const jogTargetKey = JSON.stringify([currentProject?.id, selectedIds, modelRunDirections, dimensionKey]);

  const customParams = (dim: DimensionDescriptor) =>
    draft[dim.key] ?? manualJog[axisFor(dim)] ?? DEFAULT_MANUAL_JOG[axisFor(dim)]!;
  const customSpeed = (dim: DimensionDescriptor) => {
    const axis = axisFor(dim);
    const ids = deviceIdsForAxis(axis);
    const models = selectedObjects.filter(item => ids.includes(item.id));
    return modelJogSpeed(models, motors, axis, customParams(dim).velocity);
  };

  // 实体点动需要明确的满行程速度，默认档从对应虚轴的模型参数读取。
  const goReady = useOptionalGoReady();
  const session = usePlcSessions().keyOf(selectedIds);
  usePanelMotionTarget(panelDisabled || !currentProject || !goReady ? null : manualPanelTarget({
    projectId: currentProject.id, session, selectedIds, snapshots, objects: selectedObjects, motors,
    dimensions, editingPose, entries: goReady.state.entries, arm: goReady.arm, cancel: goReady.cancel,
    clearForJog: goReady.clearForJog, isYielding: goReady.isYielding,
    customParams: useDefaultSpeed ? null : customParams,
    formatSpeed: (velocity, dim) =>
      formatLengthFamily(velocity, speedUnit(dim.unit), display, { canonicalPrecision: 1 }),
  }), panelReason);

  const stopHoldingJog = useCallback(() => {
    const snapshot = jogHoldRef.current;
    if (!snapshot) return;
    jogHoldRef.current = null;
    setWaitNotice(null);
    if (!snapshot.started) return;
    endScreenJog();
    noteJogReleased("model", snapshot.items[0]!.virtualAxisType, snapshot.deviceIds);
    void sendJogModel(buildJogModelItems({ ...snapshot, dir: 0 }));
  }, []);

  /** 主控拒绝起动时，用最新状态说明为什么不能动 */
  const explainRef = useRef<(hold: JogHoldSnapshot) => string | undefined>(() => undefined);
  explainRef.current = ({ deviceIds, items }) => jogRefusalReason(
    deviceIds.flatMap((id) => {
      const snapshot = getById(id);
      return snapshot ? [{ id, name: snapshot.descriptor.name, modelStatus: snapshot.modelStatus }] : [];
    }),
    items[0]!.virtualAxisType,
  );

  /** 所选物体正在回原或 GO 时先停下，停稳后再发点动。返回这次按住是否还有效 */
  const clearForJog = goReady?.clearForJog;
  const proceed = useCallback((hold: JogHoldSnapshot): boolean => {
    const clearance = clearForJog?.(hold.selectedIds) ?? JOG_READY;
    if (clearance.state === "blocked") {
      toast.warning(clearance.notice);
      return false;
    }
    if (clearance.state === "wait") {
      setWaitNotice(clearance.notice);
      return true;
    }
    if (!tryStartScreenJog()) return false;
    hold.started = true;
    setWaitNotice(null);
    void sendJogModel(hold.items, () => explainRef.current(hold));
    return true;
  }, [clearForJog]);

  // 遥测只在数值变化时到，等停稳时自己定时再问。松开、按了停止或等太久就作罢，不会再起动
  const waiting = waitNotice !== null;
  useEffect(() => {
    if (!waiting) return;
    const giveUp = () => {
      if (jogHoldRef.current?.started) return;
      jogHoldRef.current = null;
      setWaitNotice(null);
    };
    const until = Date.now() + JOG_WAIT_LIMIT_MS;
    const timer = setInterval(() => {
      const hold = jogHoldRef.current;
      if (!hold || hold.started) return;
      if (Date.now() >= until) {
        toast.warning("设备还没停稳，检查后重按");
        giveUp();
      } else if (!proceed(hold)) giveUp();
    }, 100);
    const offCancel = onWaitingJogCancelled(giveUp);
    return () => {
      clearInterval(timer);
      offCancel();
    };
  }, [waiting, proceed]);

  /** 返回是否起动了点动 */
  const handleJogStart = (dimKey: string, dir: 1 | -1, trigger: JogTrigger): boolean => {
    if (disabled || jogHoldRef.current) return false;
    const dim = dimensions.find((item) => item.key === dimKey);
    if (!dim) return false;
    const velocity = useDefaultSpeed ? 0 : customSpeed(dim).velocity;
    if (!useDefaultSpeed && !velocity) return false;
    const command = {
      deviceIds: deviceIdsForAxis(axisFor(dim)),
      dimKey,
      useDefaultSpeed,
      velocity,
      accelDecelTime: customParams(dim).accelDecelTime,
    };
    const items = buildJogModelItems({ ...command, dir, modelRunDirections });
    if (items.length === 0) return false;
    const hold: JogHoldSnapshot = { ...command, trigger, selectedIds, items, started: false };
    if (!proceed(hold)) return false;
    jogHoldRef.current = hold;
    return true;
  };

  const handleJogStop = (dimKey: string, trigger: JogTrigger | "keyboard") => {
    const hold = jogHoldRef.current;
    if (hold?.dimKey !== dimKey) return;
    // 按钮组失焦（"keyboard"）只停按钮上方向键起的点动，3D 视图里按住的键另由画布管
    const buttonKey = typeof hold.trigger === "string" && hold.trigger !== VIEWPORT_KEY_TRIGGER;
    if (trigger === "keyboard" ? buttonKey : hold.trigger === trigger) stopHoldingJog();
  };

  // 3D 视图有焦点时按键点动：每根虚轴一对键，起停和按住屏幕上的按钮一样；换了物体或运行方向就停
  const keyJogRef = useRef({ start: handleJogStart, stop: handleJogStop });
  keyJogRef.current = { start: handleJogStart, stop: handleJogStop };
  const keyJogTarget = useMemo((): ViewportJogTarget | null => {
    if (disabled) return null;
    const target: ViewportJogTarget = {};
    for (const dimKey of dimensionKey.split(",").filter(Boolean)) {
      const keys = VIRTUAL_AXIS_JOG_KEYS[axisOfKey(dimKey)];
      for (const [key, dir] of [[keys.positive, 1], [keys.negative, -1]] as const) {
        target[key] ??= () =>
          keyJogRef.current.start(dimKey, dir, VIEWPORT_KEY_TRIGGER)
            ? () => keyJogRef.current.stop(dimKey, VIEWPORT_KEY_TRIGGER)
            : null;
      }
    }
    return target;
  }, [disabled, dimensionKey, jogTargetKey]);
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
  }, [hostDocument, jogTargetKey, stopHoldingJog]);

  // 点动中物体变为不可操作（如离线）时按钮会被禁用、收不到松开，主动停下
  useEffect(() => {
    if (disabled) stopHoldingJog();
  }, [disabled, stopHoldingJog]);

  useEffect(() => {
    setDraft(buildDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimensionKey, manualJog]);

  const commit = useCallback(
    async (next: Record<string, VirtualAxisJogParams>) => {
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
        <div className="flex h-9 items-center justify-between gap-2 bg-muted px-3">
          <span className="shrink-0">点动控制</span>
          {waitNotice ? (
            <span role="status" title={waitNotice} className="min-w-0 flex-1 truncate text-body-sm text-warning">{waitNotice}</span>
          ) : motionNotice}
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
              const value = customParams(dim);
              const { max, velocity: displayVelocity } = customSpeed(dim);
              // 旧工程可能保存了 0。保留零位供改值，不能直接以 0 起动而触发主控默认速度。
              const min = displayVelocity && max > PANEL_JOG_MIN_SPEED ? PANEL_JOG_MIN_SPEED : 0;
              const fixedSpeed = max <= PANEL_JOG_MIN_SPEED && displayVelocity === max;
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
                      turns={turnsOn(axisFor(dim))}
                      disabled={disabled || (!useDefaultSpeed && !displayVelocity)}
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
                          min={min}
                          max={Math.max(PANEL_JOG_MIN_SPEED, max)}
                          step={PANEL_JOG_MIN_SPEED}
                          disabled={settingsDisabled || fixedSpeed}
                          aria-label={`${axisLabel} ${dim.label} 速度`}
                          className="flex-1"
                          onValueChange={(next) =>
                            setDraft((prev) => ({
                              ...prev,
                              [dim.key]: { ...prev[dim.key]!, velocity: next[0] ?? PANEL_JOG_MIN_SPEED },
                            }))
                          }
                          onValueCommit={(next) => {
                            const nextDraft = {
                              ...draft,
                              [dim.key]: { ...draft[dim.key]!, velocity: next[0] ?? PANEL_JOG_MIN_SPEED },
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
