import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine } from "lucide-react";
import { PANEL_JOG_MIN_SPEED } from "@shared/panel/jog";
import { Checkbox } from "@/app/components/ui/checkbox";
import { Input } from "@/app/components/ui/input";
import { Slider } from "@/app/components/ui/slider";
import { PanelMotionDisplay } from "@/app/panel/panel-motion-display";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { endScreenJog, tryStartScreenJog } from "../../hooks/jog-start-throttle";
import { useProjectStore } from "../../hooks/use-project-store";
import { MOTOR_JOG_KEYS, useViewportJogTarget, type ViewportJogTarget } from "../../hooks/viewport-jog-keys";
import {
  debugAccelDisplayUnit, debugDisplayPrecision, debugSpeedDisplayUnit, formatDebugDisplayValue,
  toDebugDisplayValue, toRoundedDebugCanonicalValue,
} from "./build-debug-display";
import { applyJogMotor } from "./build-debug-native";
import { motorAxisDirection, motorSpeedLimit, type MotorJogParams } from "./debug-jog-params";
import { useDebugPanelMotion } from "./debug-panel-motion";
import { JogButton } from "./jog-button";

type Options = Omit<Parameters<typeof useDebugPanelMotion>[0], "customParams"> & {
  panelLayout: boolean;
  screenAllowed: boolean;
  stopGeneration?: number;
  observeCommand: (label: string, command: Promise<void>) => Promise<void>;
};

// 草稿仅在调试期间保留。速度从最低档开始，加减速度首次由操作员填写。
const initialDraft: MotorJogParams = { velocity: PANEL_JOG_MIN_SPEED, acceleration: 0 };

export function useDebugJogControls({
  panelLayout, screenAllowed, stopGeneration, observeCommand, ...options
}: Options) {
  const { ids, selection, plcSession, rangeProtect } = options;
  const { findMotor } = useProjectStore();
  const display = useSessionDisplayLengthUnit();
  const motors = ids.map(id => findMotor(id));
  const rotary = motors[0]?.axisType === 1;
  const mixed = motors.some(motor => motor?.axisType !== motors[0]?.axisType);
  const directions: Record<number, 0 | 1> = {};
  let maxSpeed = Infinity;
  for (const motor of motors) {
    if (!motor) continue;
    const direction = motorAxisDirection(motor);
    if (direction !== null) directions[motor.id] = direction;
    maxSpeed = Math.min(maxSpeed, motorSpeedLimit(motor) ?? 0);
  }
  const ready = ids.length > 0 && ids.every(id => directions[id] !== undefined);
  const canCustomize = ready && !mixed && maxSpeed >= PANEL_JOG_MIN_SPEED && Number.isFinite(maxSpeed);
  const group = JSON.stringify([selection, ids, directions, rotary, mixed]);
  const [customGroup, setCustomGroup] = useState<string | null>(null);
  const [drafts, setDrafts] = useState({ linear: initialDraft, rotary: initialDraft });
  const axis = rotary ? "rotary" : "linear";
  const draft = drafts[axis];
  const update = (change: Partial<MotorJogParams>) =>
    setDrafts(prev => ({ ...prev, [axis]: { ...prev[axis], ...change } }));
  useEffect(() => { setCustomGroup(null); }, [group, plcSession]);
  const custom = customGroup === group;
  const params = custom ? draft : null;
  const invalidSpeed = !Number.isFinite(draft.velocity) || draft.velocity < PANEL_JOG_MIN_SPEED || draft.velocity > maxSpeed;
  const invalidAcceleration = !Number.isInteger(draft.acceleration) || draft.acceleration < 1 || draft.acceleration > 65535;
  const enabled = ready && screenAllowed && (!custom || (canCustomize && !invalidSpeed && !invalidAcceleration));
  const notice = useDebugPanelMotion({
    ...options, available: options.available && enabled, customParams: params,
  });

  const start = (dir: 1 | -1) => {
    if (!enabled || !tryStartScreenJog()) return false;
    void observeCommand("点动", applyJogMotor(ids, dir, rangeProtect, directions, params)).catch(() => {});
    return true;
  };
  const stop = () => {
    endScreenJog();
    void observeCommand("停止点动", applyJogMotor(ids, 0, rangeProtect, directions, null)).catch(() => {});
  };

  // 目标或运动参数变化时卸载旧按钮，按下时保存的回调只停止原目标。
  const holdKey = JSON.stringify([group, stopGeneration, rangeProtect, params]);
  // 3D 视图有焦点时按 ↑ ↓ 点动，起停和按住点动按钮一样；目标或运动参数变了就停下按住的键，停的是起动时那批电机
  const keyJogRef = useRef({ start, stop });
  keyJogRef.current = { start, stop };
  const keyJogTarget = useMemo((): ViewportJogTarget | null => {
    if (!enabled) return null;
    const hold = (direction: 1 | -1) => () => {
      const jog = keyJogRef.current;
      return jog.start(direction) ? jog.stop : null;
    };
    return { [MOTOR_JOG_KEYS.positive]: hold(1), [MOTOR_JOG_KEYS.negative]: hold(-1) };
  }, [enabled, holdKey]);
  useViewportJogTarget(keyJogTarget);
  const buttons = ([1, -1] as const).map((direction) => {
    const up = direction === 1;
    const Icon = up ? (rangeProtect ? ArrowUpToLine : ArrowUp) : (rangeProtect ? ArrowDownToLine : ArrowDown);
    return (
      <JogButton
        key={holdKey + direction}
        direction={direction}
        session={plcSession}
        dataGuide={up ? "console-real-axis-jog" : undefined}
        ariaLabel={(rangeProtect ? "限位" : "") + (up ? "向上点动" : "向下点动")}
        className={panelLayout ? "min-w-0 rounded-sm border-0 bg-foreground text-background hover:bg-foreground/80" : undefined}
        disabled={!enabled}
        onHoldStart={start}
        onHoldEnd={stop}
      >
        <Icon className="size-5" aria-hidden />
      </JogButton>
    );
  });
  const toggle = (
    <Checkbox
      checked={!custom}
      disabled={!screenAllowed || (!custom && !canCustomize)}
      title={mixed ? "不同轴类型不能共用点动参数" : ready && !canCustomize ? "请检查最大轴速度" : undefined}
      onCheckedChange={checked => setCustomGroup(checked === true ? null : group)}
    >
      默认速度
    </Checkbox>
  );
  const speedUnit = rotary ? "°/s" : debugSpeedDisplayUnit(display);
  const accelUnit = rotary ? "°/s²" : debugAccelDisplayUnit(display);
  const shown = (value: number) => rotary ? value : toDebugDisplayValue(value, display);
  const field = (key: keyof MotorJogParams, unit: string) => {
    const speed = key === "velocity";
    const precision = speed ? 1 : 0;
    const min = speed ? PANEL_JOG_MIN_SPEED : 1;
    const max = speed ? maxSpeed : 65535;
    const value = draft[key];
    return (
      <div className="flex min-w-0 items-center gap-1">
        <Input
          type="number"
          aria-label={(speed ? "点动速度 " : "点动加减速度 ") + unit}
          aria-invalid={value !== 0 && (speed ? invalidSpeed : invalidAcceleration)}
          value={!value ? "" : rotary ? value : formatDebugDisplayValue(value, display, precision)}
          placeholder="请设置"
          min={shown(min)} max={shown(max)} step={shown(min)}
          precision={rotary ? precision : debugDisplayPrecision(precision, display)}
          disabled={!canCustomize || !screenAllowed}
          onChange={event => {
            const raw = Number(event.target.value);
            update({ [key]: rotary ? raw : toRoundedDebugCanonicalValue(raw, display, precision) });
          }}
          className="w-24 px-2 text-right font-mono text-mono-sm tabular-nums"
        />
        <span className="w-14 text-body-sm text-muted-foreground">{unit}</span>
      </div>
    );
  };
  const fields = custom && (
    <div key={group + display} className={panelLayout
      ? "col-span-2 grid min-w-0 gap-2"
      : "flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2"}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 text-body-sm text-muted-foreground">速度</span>
        <Slider
          aria-label="调节点动速度"
          value={[Math.min(maxSpeed, Math.max(PANEL_JOG_MIN_SPEED, draft.velocity))]}
          min={PANEL_JOG_MIN_SPEED} max={Math.max(PANEL_JOG_MIN_SPEED, maxSpeed)} step={PANEL_JOG_MIN_SPEED}
          disabled={!screenAllowed || !canCustomize || maxSpeed === PANEL_JOG_MIN_SPEED}
          className="min-w-12 flex-1"
          onValueChange={([velocity]) => update({ velocity })}
        />
        {field("velocity", speedUnit)}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-body-sm text-muted-foreground">加减速度</span>
        {field("acceleration", accelUnit)}
      </div>
    </div>
  );
  const meter = <PanelMotionDisplay variant="debug" debugNotice={notice} />;
  return { toggle, fields, buttons, meter };
}
