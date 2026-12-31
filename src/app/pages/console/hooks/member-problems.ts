import { useRef } from "react";
import { useProject } from "@/app/project/use-project";
import type { ControlledObjectSnapshot, MotorMonitorSnapshot } from "../components/monitor-grid/monitor-data";
import {
  classifyModelStatus,
  isProtectedModelStatus,
  isUncoupledModelStatus,
  modelStatusLabel,
  motorRuntimeStatusFromLive,
} from "../components/monitor-grid/monitor-status";
import { useControlledObjects } from "./use-controlled-objects";
import type { ExecCard } from "./use-exec-cards";
import type { FaderSlotState } from "./use-executor-slots";

/**
 * 动作里的一台模型现在为什么不能参加。
 * offline 所在主控不能用或它没有上报；fault 报警、保护，或电机报警导致的未耦合：
 * 推子槽的安全组关着时不带它，开着时整条不能准备、不能执行。
 * uncoupled 还没耦合、disabled 禁用：准备时一律拦下。准备好以后才变成这样的和报错一样处理。
 */
export type MemberProblem = {
  kind: "offline" | "fault" | "uncoupled" | "disabled";
  label: string;
  /** 具体是什么报警 */
  detail?: string;
};

export type MemberProblems = ReadonlyMap<number, MemberProblem>;

export const NO_PROBLEMS: MemberProblems = new Map();

type ModelState = Pick<ControlledObjectSnapshot, "live" | "modelStatus" | "descriptor">;
type MotorState = Pick<MotorMonitorSnapshot, "id" | "live" | "axisStatus" | "driveAlarmCode">;

const problemOf = ({ live, modelStatus }: ModelState, motorAlarmed: boolean): MemberProblem | null => {
  if (!live) return { kind: "offline", label: "离线" };
  if (modelStatus === null) return { kind: "uncoupled", label: "未耦合" };
  const label = modelStatusLabel(modelStatus);
  if (classifyModelStatus(modelStatus) === "alarm") return { kind: "fault", label: "报警", detail: label };
  if (isProtectedModelStatus(modelStatus)) return { kind: "fault", label };
  if (!isUncoupledModelStatus(modelStatus)) return null;
  if (motorAlarmed) return { kind: "fault", label: "电机报警" };
  return { kind: classifyModelStatus(modelStatus) === "disabled" ? "disabled" : "uncoupled", label };
};

export const problemText = ({ label, detail }: Pick<MemberProblem, "label" | "detail">): string =>
  detail ? `${label}（${detail}）` : label;

/** 有问题的模型，正常的不在里面 */
export const memberProblems = (
  snapshots: readonly ModelState[],
  motorSnapshots: readonly MotorState[],
  motors: readonly { id: number; controlledObjectId: number | null }[],
): MemberProblems => {
  const alarmed = new Set(motorSnapshots.filter((motor) => motorRuntimeStatusFromLive(motor) === "error").map(({ id }) => id));
  const alarmedObjects = new Set(alarmed.size === 0 ? [] : motors.flatMap((motor) =>
    motor.controlledObjectId !== null && alarmed.has(motor.id) ? [motor.controlledObjectId] : []));
  return new Map(snapshots.flatMap((snapshot) => {
    const problem = problemOf(snapshot, alarmedObjects.has(snapshot.descriptor.id));
    return problem ? [[snapshot.descriptor.id, problem] as const] : [];
  }));
};

const sameProblems = (left: MemberProblems, right: MemberProblems): boolean =>
  left.size === right.size && [...left].every(([id, { kind, label, detail }]) => {
    const other = right.get(id);
    return other?.kind === kind && other.label === label && other.detail === detail;
  });

/** 内容没变时引用不变，位置刷新不会让用到它的地方重算 */
export const useMemberProblems = (): MemberProblems => {
  const { snapshots, motorSnapshots } = useControlledObjects();
  const motors = useProject().currentProject?.document?.setup.motors;
  const known = useRef<MemberProblems>(NO_PROBLEMS);
  const next = memberProblems(snapshots, motorSnapshots, motors ?? []);
  if (!sameProblems(known.current, next)) known.current = next;
  return known.current;
};

export type AbsentMember = Pick<MemberProblem, "label" | "detail"> & { id: number };

const absentOf = (id: number, { label, detail }: MemberProblem): AbsentMember => ({ id, label, ...(detail ? { detail } : {}) });
const notJoined = (id: number): AbsentMember => ({ id, label: "未参加" });

/**
 * 这次带不上的成员。准备前只有离线和报错的，未耦合、禁用的不在里面，它们要拦下整条；
 * 准备好以后（prepared）什么问题都算，掉了耦合也走不了。
 */
export const absentMembers = (members: Iterable<number>, problems: MemberProblems, prepared: boolean): AbsentMember[] =>
  [...members].flatMap((id) => {
    const problem = problems.get(id);
    return problem && (prepared || problem.kind === "offline" || problem.kind === "fault") ? [absentOf(id, problem)] : [];
  });

/**
 * 一条动作这次带哪几台：有问题的不带，其余照常。安全组开着时少一台都不行，一台都带不上也不行（blocked）。
 * joined 是准备时（prepared）或上次运行时带上的，没在里面的这次也不带；没给就是全部成员。
 */
export const splitMembers = (
  members: Iterable<number>, problems: MemberProblems,
  { safeGroup, joined, prepared = false }: { safeGroup: boolean; joined?: readonly number[]; prepared?: boolean },
): { going: number[]; away: AbsentMember[]; blocked: boolean } => {
  const all = [...members];
  const away = all.flatMap((id) => {
    const [problem] = absentMembers([id], problems, prepared);
    return problem ? [problem] : joined && !joined.includes(id) ? [notJoined(id)] : [];
  });
  const going = all.filter((id) => !away.some((item) => item.id === id));
  return { going, away, blocked: away.length > 0 && (safeGroup || going.length === 0) };
};

/** 运行中它是不是走不下去了。多帧动作里的断使能指令会让模型变成禁用，那是编排好的 */
export const dropsOut = (problem: MemberProblem | undefined, singleFrame: boolean): boolean =>
  problem !== undefined && (singleFrame || problem.kind !== "disabled");

/**
 * 推子槽上「缺 N 台」的是哪几台，从准备前一直显示到结束。现在又好了的也列出来：准备时没带上的写「未参加」，
 * 运行中掉队的写「中途离线」。都要重新准备才会带上，运行中绝不加入。
 */
export const slotAbsence = (
  members: Iterable<number>, problems: MemberProblems,
  slot: Pick<FaderSlotState, "phase" | "members">, task?: Pick<ExecCard, "status" | "sequenceHandle" | "dropped">,
): AbsentMember[] => {
  const joined = task ? task.sequenceHandle?.deviceId : slot.members;
  if (task && task.status !== "stopped" && task.status !== "completed") {
    return [...members].flatMap((id) => {
      const reason = task.dropped?.get(id);
      if ((!joined || joined.includes(id)) && reason === undefined) return [];
      const problem = problems.get(id);
      return [problem ? absentOf(id, problem) : reason === undefined ? notJoined(id) : { id, label: `中途${reason}` }];
    });
  }
  return splitMembers(members, problems, { safeGroup: false, joined, prepared: !task && slot.phase === "ready" }).away;
};

/** 「升降灯架-03 离线」「升降灯架-03 等 2 台离线」；原因不同时写「离线或报错」 */
export const absenceNotice = (absent: readonly AbsentMember[], nameOf: (id: number) => string): string => {
  const [first] = absent;
  if (!first) return "";
  if (absent.length === 1) return `${nameOf(first.id)} ${problemText(first)}`;
  const reason = absent.every(({ label }) => label === first.label) ? first.label : "离线或报错";
  return `${nameOf(first.id)} 等 ${absent.length} 台${reason}`;
};
