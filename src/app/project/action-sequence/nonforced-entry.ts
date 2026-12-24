import { AXIS_NAMES, hpyOf, pythonRoundInt, ulp, type AxisName, type Hpy, type NearestParameters } from "./algorithm-params";
import { axisDelta } from "./entry-model";
import { checkFrame, followPath, prepareContext, stateAt, type Candidate, type Context, type Track } from "./nonforced-curve";
import { prepareAxisMove, type EntryMove, type SolveMove } from "./nonforced-move";
import { searchNonforced } from "./nonforced-search";

export { entryMovePositionAt, type EntryMove } from "./nonforced-move";

/** python/就近算法/非强制/非强制就近.py 的单次 Move 接入接口。 */
type Route = { plc_id: string; model_id: number; device_id: number };
type MoveAxis = Route & { axis: AxisName; axisIndex: number; role: "run_up" | "reposition" };
export type NonforcedEntryMove = MoveAxis & EntryMove & { sendTime: number; beforeJoinMs: number };
export type NonforcedDeviceRow = Route & {
  current_HPY: Hpy;
  join_HPY: Hpy;
  join_velocity_HPY: Hpy;
  axes: { axis: AxisName; kind: "in_place" | "run_up" | "reposition" }[];
};

export type NonforcedFrameSelectionMode =
  | "specified_frame"
  | "action_boundary"
  | "current_segment_first"
  | "nearest_whole_action";

type EntryPlan = {
  selected_curve_time_ms: number;
  clock_start_ms: number;
  entry_lead_ms: number;
  entry_moves: NonforcedEntryMove[];
  resume_moves: never[];
  devices: NonforcedDeviceRow[];
};

type Result = { message: string; reverse: boolean; frame_selection_mode: NonforcedFrameSelectionMode };
export type NonforcedPlannedResult = EntryPlan & Result & { status: "planned"; trajectory_run: false };
export type NonforcedEntryResult =
  | NonforcedPlannedResult
  | (Result & { status: "infeasible"; reasons: string[] })
  | { status: "invalid_input"; message: string };

type WaitingAxis = { row: MoveAxis; move: EntryMove };
type MovingAxis = { row: MoveAxis; solve: SolveMove };

/** 下发时刻按整数毫秒取整，先试自然接续时间和边界，再按停车偏差微调并复核全部轴。 */
const solveTogether = (
  ctx: Context, candidate: Candidate, moving: MovingAxis[], wait: number, preferred: number,
): { clock: number; lead: number; solved: WaitingAxis[] } | null => {
  const { frame } = candidate;
  const low = Math.ceil(Math.max(candidate.low, wait) - 1e-9);
  const high = Math.floor(candidate.high + 1e-9);
  if (low > high) return null;
  const direction = ctx.reverse ? -1 : 1;
  const startClock = (lead: number) => {
    const stamp = pythonRoundInt(frame - direction * lead);
    return direction * (frame - stamp) + 1e-9 < wait
      ? direction * Math.floor(direction * frame - wait)
      : stamp;
  };
  let best: { clock: number; lead: number; solved: WaitingAxis[] } | null = null;
  let bestError = Infinity;
  const times = moving.length ? [Math.min(high, Math.max(low, preferred)), low, high, (low + high) / 2] : [low];
  const tried = new Set<number>();
  const retry: number[] = [];
  function* candidateClocks() {
    for (const lead of times) yield startClock(lead);
    if (!best && retry.length && retry[0]! >= low && retry[0]! <= high) {
      const stamp = direction * Math.floor(direction * frame - retry[0]!);
      const lead = direction * (frame - stamp);
      if (low - 1e-9 <= lead && lead <= high + 1e-9) yield stamp;
    }
    if (!best && moving.length && ctx.specified && Number.isFinite(high)) {
      const center = pythonRoundInt(times[0]!);
      for (let offset = 1; offset <= Math.min(8, high - low); offset++) {
        for (const tick of [center + offset, center - offset]) {
          if (best) return;
          if (tick >= low && tick <= high) yield startClock(tick);
        }
      }
    }
  }
  for (const clock of candidateClocks()) {
    if (tried.has(clock)) continue;
    tried.add(clock);
    const lead = frame === clock ? 0 : direction * (frame - clock);
    if (lead < low || lead > high || lead < 0 || lead + 1e-9 < wait) continue;
    const solved: WaitingAxis[] = [];
    let error = 0;
    let shifted: number | undefined;
    for (const { row, solve } of moving) {
      const result = solve(lead / 1000, tried.size === 1 ? retry : undefined);
      if (!result.move) {
        const adjusted = result.adjusted;
        if (adjusted !== undefined && adjusted * 1000 >= low - 1e-6 && adjusted * 1000 <= high + 1e-6 && times.length < 7) {
          times.push(adjusted * 1000 + 0.5);
        }
        break;
      }
      if (result.error >= bestError) break;
      if (result.error > error) {
        error = result.error;
        shifted = result.adjusted;
      }
      solved.push({ row, move: result.move });
    }
    if (solved.length !== moving.length) continue;
    best = { clock, lead, solved };
    bestError = error;
    if (error < 0.0005) break;
    if (shifted !== undefined && shifted * 1000 >= low && shifted * 1000 <= high && times.length < 7) {
      times.push(shifted * 1000, shifted * 1000 + 0.5);
    }
  }
  return best;
};

const buildEntryPlan = (ctx: Context, candidate: Candidate): EntryPlan | null => {
  const { frame, states } = candidate;
  if (frame < 0 || !Number.isInteger(frame) || frame > Math.max(...ctx.tracks.map((t) => t.clock.last))) return null;
  const devices: NonforcedDeviceRow[] = [];
  const fixed: WaitingAxis[] = [];
  const moving: MovingAxis[] = [];
  let wait = 0;
  let preferred = 0;
  for (const [n, track] of ctx.tracks.entries()) {
    const { model, current, clock, periods, axes } = track;
    const state = states[n]!;
    const timeLeft = (ctx.reverse ? frame - clock.begin : clock.end - frame) / 1000;
    const route = { plc_id: String(model.plc_id), model_id: model.model_id, device_id: model.device_id ?? model.model_id };
    for (const [i, axis] of AXIS_NAMES.entries()) {
      const row: MoveAxis = { ...route, axis, axisIndex: i, role: "reposition" };
      if (!axes.includes(axis)) {
        state.position[i] = current[i]!;
        state.velocity[i] = 0;
        const cyclic = (model.model_type === 4 && i === 0) || (model.model_type === 7 && i === 2);
        if (track.lower[i] === current[i] && track.upper[i] === current[i] &&
            (cyclic || current[i] !== Math.round(current[i]! * 10) / 10)) {
          fixed.push({ row, move: { pos: current[i]!, vel: 0, accVel: 0, decVel: 0 } });
          continue;
        }
      }
      const path = Math.abs(state.velocity[i]!) > ctx.tolerance ? followPath(track, frame, i, state, ctx.tolerance) : null;
      const prepared = prepareAxisMove(ctx, track, i, state, path, timeLeft);
      if (!prepared) return null;
      if ("solve" in prepared) {
        moving.push({ row: { ...row, role: "run_up" }, solve: prepared.solve });
      } else {
        if (!axes.includes(axis) && Math.abs(axisDelta(prepared.move.pos - current[i]!, periods[i])) > 1e-9) return null;
        fixed.push({ row, move: prepared.move });
      }
      wait = Math.max(wait, prepared.wait * 1000);
      preferred = Math.max(preferred, prepared.hint * 1000);
    }
    devices.push({ ...route, current_HPY: current, join_HPY: state.position, join_velocity_HPY: state.velocity, axes: [] });
  }
  const result = solveTogether(ctx, candidate, moving, wait, preferred);
  if (!result) return null;
  const { clock, lead, solved } = result;
  const moves = [...fixed, ...solved].map(({ row, move }) => ({ ...row, ...move, sendTime: clock, beforeJoinMs: lead }));
  moves.sort((a, b) => a.model_id - b.model_id || a.axisIndex - b.axisIndex);
  const lookup = new Map(moves.map((row) => [`${row.model_id}:${row.axisIndex}`, row]));
  for (const [n, device] of devices.entries()) {
    device.axes = AXIS_NAMES.map((axis, i) => {
      const move = lookup.get(`${device.model_id}:${i}`)!;
      const delta = axisDelta(move.pos - device.current_HPY[i]!, ctx.tracks[n]!.periods[i]);
      const kind = move.role !== "run_up" && Math.abs(delta) <= 1e-9 ? "in_place" : move.role;
      return { axis, kind };
    });
  }
  return {
    selected_curve_time_ms: frame, clock_start_ms: clock, entry_lead_ms: lead,
    entry_moves: moves, resume_moves: [], devices,
  };
};

/** 从头启动及就近兜底均以默认参数停到各自起点，错时起步的模型也必须从零速开始。 */
const buildStartPlan = (ctx: Context): EntryPlan | null => {
  const frame = ctx.reverse ? Math.max(...ctx.tracks.map((t) => t.clock.last)) : Math.min(...ctx.tracks.map((t) => t.clock.first));
  const tracks: Track[] = [];
  const states: Candidate["states"] = [];
  for (const track of ctx.tracks) {
    const { model, clock } = track;
    const state = stateAt(track, ctx.reverse ? clock.last : clock.first, true);
    if (track.active.some((i) => Math.abs(state.velocity[i]!) > ctx.tolerance)) return null;
    states.push({ position: state.position, velocity: [0, 0, 0] });
    const limits = (name: "velocity" | "acceleration" | "deceleration"): Hpy => {
      const max = model[`max_${name}_HPY`] ?? model.max_acceleration_HPY;
      const defaults = hpyOf(model[`default_${name}_HPY`] ?? max, `模型${model.model_id}的默认${name}参数`, true);
      return defaults.map((v, i) => Math.min(max[i]!, v)) as Hpy;
    };
    tracks.push({ ...track, model: {
      ...model,
      max_velocity_HPY: limits("velocity"),
      max_acceleration_HPY: limits("acceleration"),
      max_deceleration_HPY: limits("deceleration"),
    } });
  }
  return buildEntryPlan({ ...ctx, tracks }, { frame, states, low: 0, high: Infinity, peak: 0, sum: 0 });
};

const calculate = (input: NearestParameters): NonforcedEntryResult => {
  const ctx = prepareContext(input);
  const { reverse, specified, begin, end } = ctx;
  const { nearest_start: nearest = true, stopped_time_ms: stopped, specified_time_ms: frame } = input.command;
  let mode: NonforcedFrameSelectionMode;
  let plan: EntryPlan | null = null;
  if (specified) {
    mode = "specified_frame";
    if (frame === undefined || !Number.isFinite(frame)) throw new Error("指定帧启动时必须提供有效的指定接入时间");
    if (frame < begin || frame > end) throw new Error("指定帧超出动作时间范围");
    const terminal = reverse ? begin : end;
    if (!Number.isFinite(terminal) || Math.abs(frame - terminal) > 8 * ulp(terminal)) {
      const candidate = checkFrame(ctx, frame, true);
      if (candidate) plan = buildEntryPlan(ctx, candidate);
    }
  } else if (!nearest) {
    mode = "action_boundary";
    plan = buildStartPlan(ctx);
  } else {
    mode = stopped == null ? "nearest_whole_action" : "current_segment_first";
    const { entry_max_skip_ms: maxSkip = 3000 } = input.settings ?? {};
    plan = searchNonforced(ctx, stopped, maxSkip, (candidate) => buildEntryPlan(ctx, candidate)) ?? buildStartPlan(ctx);
  }
  if (!plan) {
    return {
      status: "infeasible", message: "当前帧没有符合整毫秒发送要求的单次 Move 方案",
      reverse, frame_selection_mode: mode, reasons: [],
    };
  }
  return { ...plan, status: "planned", message: "接入方案已生成", reverse, trajectory_run: false, frame_selection_mode: mode };
};

/** 维持控台原有的非法输入返回形式，与无可行方案区分。 */
export const calculateNonforcedEntry = (input: NearestParameters): NonforcedEntryResult => {
  try {
    return calculate(input);
  } catch (error) {
    return { status: "invalid_input", message: error instanceof Error ? error.message : "无法解析就近参数" };
  }
};
