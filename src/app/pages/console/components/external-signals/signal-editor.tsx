import { Crosshair } from "lucide-react";
import type { SignalCondition, SignalRule, SignalTarget, TimecodeFrame } from "@shared/external-signals";
import { Button } from "@/app/components/ui/button";
import { sameSignalTarget, type SignalTargetOption } from "../../hooks/external-signals";
import { useTimecodeFrame } from "./timecode-display";

export type RuleDraft = SignalRule & { target?: SignalTarget };
export const signalNames = { timecode: "Timecode", dmx512: "DMX512", psn: "PSN" };
const axes = ["x", "y", "z"] as const;
const edgeNames = { enter: "进入", exit: "离开" };
const label = "flex min-w-0 flex-col gap-1 text-body-sm text-muted-foreground";
const field = "h-10 w-full min-w-0 rounded-sm border border-border bg-input-background px-2 text-body-md text-foreground focus:outline-1 focus:outline-ring";
const numeric = `${field} font-mono tabular-nums`;

export function defaultCondition(type: SignalCondition["type"]): SignalCondition {
  switch (type) {
    case "timecode": return { type, condition: { timecode: "00:00:00:00", fps: 24 } };
    case "dmx512": return { type, condition: { channel: 1, min: 128, max: 255, edge: "enter" } };
    case "psn": return { type, condition: { trackerId: 1, bounds: {}, edge: "enter", holdMs: 0 } };
  }
}

const numberText = (n: number) => Number.isFinite(n) ? n : "—";

export function conditionSummary(rule: SignalCondition) {
  const { type, condition } = rule;
  if (type === "timecode") return [condition.timecode || "—", `${numberText(condition.fps)} FPS`];
  if (type === "dmx512") return [
    `CH ${numberText(condition.channel)}`,
    `${edgeNames[condition.edge]} ${numberText(condition.min)} – ${numberText(condition.max)}`,
  ];
  const ranges = axes.flatMap(axis => {
    const range = condition.bounds[axis];
    if (!range) return [];
    const { min, max } = range;
    const limits = min == null ? `≤ ${max}` : max == null ? `≥ ${min}` : `${min} – ${max}`;
    return [`${axis.toUpperCase()} ${limits}`];
  });
  return [
    `ID ${numberText(condition.trackerId)} · ${edgeNames[condition.edge]} · ${numberText(condition.holdMs)} ms`,
    ranges.length ? `${ranges.join("  ")} m` : "未设范围",
  ];
}

function CaptureTimecode({ onCapture }: { onCapture: (frame: TimecodeFrame) => void }) {
  const frame = useTimecodeFrame();
  return (
    <Button type="button" variant="ghost" className="h-10 bg-accent px-3 text-body-sm text-primary"
      disabled={!frame} onClick={() => frame && onCapture(frame)}
      aria-label="取当前时码" title={frame ? "取当前时码和帧率" : "时码无信号"}>
      <Crosshair aria-hidden />取当前
    </Button>
  );
}

function NumberField({ name, value, onChange, min = 0, max }: {
  name: string; value: number; onChange: (value: number) => void; min?: number; max?: number;
}) {
  return (
    <label className={label}>{name}
      <input type="number" min={min} max={max} className={numeric}
        value={Number.isFinite(value) ? value : ""} onChange={event => onChange(event.target.valueAsNumber)} />
    </label>
  );
}

function EdgeField({ value, onChange }: {
  value: keyof typeof edgeNames; onChange: (edge: keyof typeof edgeNames) => void;
}) {
  return (
    <label className={label}>触发方式
      <select className={field} value={value} onChange={event => onChange(event.target.value as keyof typeof edgeNames)}>
        {Object.entries(edgeNames).map(([edge, name]) => <option key={edge} value={edge}>{name}</option>)}
      </select>
    </label>
  );
}

function ConditionFields({ rule, update }: { rule: SignalCondition; update: (next: SignalCondition) => void }) {
  const { type, condition } = rule;
  if (type === "timecode") return (
    <>
      <div className="col-span-2 flex min-w-0 items-end gap-2 sm:col-span-3">
        <label className={`${label} flex-1`}>目标时码
          <input className={numeric} maxLength={11} placeholder="HH:MM:SS:FF" value={condition.timecode}
            onChange={event => update({ type, condition: { ...condition, timecode: event.target.value } })} />
        </label>
        <CaptureTimecode onCapture={frame => update({ type, condition: frame })} />
      </div>
      <label className={label}>帧率 (FPS)
        <input className={numeric} type="number" min={1} max={100} step="any" list="signal-fps"
          value={Number.isFinite(condition.fps) ? condition.fps : ""}
          onChange={event => update({ type, condition: { ...condition, fps: event.target.valueAsNumber } })} />
        <datalist id="signal-fps">{[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map(n => <option key={n} value={n} />)}</datalist>
      </label>
    </>
  );
  if (type === "dmx512") return (
    <>
      <NumberField name="通道 (CH)" min={1} max={512} value={condition.channel}
        onChange={channel => update({ type, condition: { ...condition, channel } })} />
      <EdgeField value={condition.edge} onChange={edge => update({ type, condition: { ...condition, edge } })} />
      <NumberField name="最小值" max={255} value={condition.min}
        onChange={min => update({ type, condition: { ...condition, min } })} />
      <NumberField name="最大值" max={255} value={condition.max}
        onChange={max => update({ type, condition: { ...condition, max } })} />
    </>
  );
  return (
    <>
      <NumberField name="追踪器 ID" value={condition.trackerId}
        onChange={trackerId => update({ type, condition: { ...condition, trackerId } })} />
      <EdgeField value={condition.edge} onChange={edge => update({ type, condition: { ...condition, edge } })} />
      <div className="sm:col-span-2">
        <NumberField name="持续时间 (ms)" value={condition.holdMs}
          onChange={holdMs => update({ type, condition: { ...condition, holdMs } })} />
      </div>
      <div className="col-span-full grid gap-3 sm:grid-cols-3">
        {axes.map(axis => (
          <div key={axis} className={label}>
            {axis.toUpperCase()} 范围 (m)
            <div className="flex items-center gap-1">
              {(["min", "max"] as const).map(side => (
                <input key={side} className={numeric} aria-label={`${axis.toUpperCase()} ${side === "min" ? "最小值" : "最大值"}`}
                  type="number" step="any" placeholder={side === "min" ? "无下限" : "无上限"}
                  value={condition.bounds[axis]?.[side] ?? ""}
                  onChange={event => {
                    const bounds = { ...condition.bounds };
                    const range = { ...bounds[axis] };
                    if (event.target.value === "") delete range[side];
                    else range[side] = event.target.valueAsNumber;
                    if (range.min == null && range.max == null) delete bounds[axis];
                    else bounds[axis] = range;
                    update({ type, condition: { ...condition, bounds } });
                  }} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export const targetPath = (option: SignalTargetOption) =>
  `${option.chapter} · ${option.channel} · ${String(option.order).padStart(2, "0")}`;

export function TargetState({ rule, option }: { rule: RuleDraft; option?: SignalTargetOption }) {
  const state = option?.state ?? (rule.target ? "绑定失效" : "待绑定");
  const invalid = state === "绑定失效" || state === "待修复";
  return (
    <span className={state === "已准备" || state === "运行中" ? "text-show" : "text-warning"}>
      {state}{invalid && rule.enabled && " · 未生效"}
    </span>
  );
}

export function SignalEditor({ rule, targets, disabled, update }: {
  rule: RuleDraft; targets: SignalTargetOption[]; disabled: boolean; update: (next: RuleDraft) => void;
}) {
  const index = targets.findIndex(option => rule.target && sameSignalTarget(option.target, rule.target));
  return (
    <fieldset aria-label="编辑选中项" disabled={disabled} className="min-w-0 space-y-3 rounded-md bg-muted p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <label className={label}>信号类型
          <select className={field} value={rule.type}
            onChange={event => update({ ...rule, ...defaultCondition(event.target.value as SignalCondition["type"]) })}>
            {Object.entries(signalNames).map(([type, name]) => <option key={type} value={type}>{name}</option>)}
          </select>
        </label>
        <ConditionFields rule={rule} update={next => update({ ...rule, ...next })} />
      </div>
      <div className="flex items-end gap-3">
        <label className={`${label} flex-1`}>启动节目动作
          <select className={field} value={index === -1 ? "" : index}
            onChange={event => update({ ...rule, target: targets[Number(event.target.value)].target })}>
            <option value="" disabled>{rule.target ? "绑定失效，请重新选择" : targets.length ? "请选择节目列表中的动作" : "暂无节目动作"}</option>
            {targets.map((option, i) => (
              <option key={i} value={i} disabled={option.state === "待修复"}>
                {option.program} / {targetPath(option)}　{option.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex h-10 shrink-0 items-center text-body-sm"><TargetState rule={rule} option={targets[index]} /></div>
      </div>
    </fieldset>
  );
}
