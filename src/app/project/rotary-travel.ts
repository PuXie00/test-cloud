import type { MoveDirection } from "@shared/csocket/move-direction";
import type { ControlType } from "./configuration-types";
import { roundProjectCoordinate } from "./project-quantity";

/**
 * 转动轴（无极旋转的 v1、多点摆偏转的 v3）没有行程尽头：目标只写 0–360°，
 * 往哪边转、多转几圈另写。界面、曲线、校验和下发的转角都从这里算。
 */

export type RotaryAxisId = "v1" | "v3";

/** 怎么转到目标。direction 按角度数值的增减，不是俯视的顺、逆时针 */
export type RotaryApproach = {
  /** 0 短弧，1 数值增大，-1 数值减小 */
  direction: 0 | 1 | -1;
  /** 多转的整圈数，不写是 0 */
  turns?: number;
};

export const TURN_DEGREES = 360;

export const ROTARY_AXES: readonly RotaryAxisId[] = ["v1", "v3"];

/** 刚转过目标不到这个角度，按已经在目标上算，不再转近一整圈 */
export const AT_TARGET_DEGREES = 1;

export const SHORTEST: RotaryApproach = { direction: 0 };

export const isRotaryAxis = (controlType: ControlType, axis: string): axis is RotaryAxisId =>
  (controlType === "continuousRotation" && axis === "v1") ||
  (controlType === "multiPointSwing" && axis === "v3");

/** 去掉浮点尾数，免得正好半圈、正好一圈判错边 */
const clean = (value: number): number => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
};

/** 换成 0–360°（不含 360）里的同一个朝向 */
export const wrapTurn = (value: number): number => {
  const wrapped = clean(((value % TURN_DEGREES) + TURN_DEGREES) % TURN_DEGREES);
  return wrapped === TURN_DEGREES ? 0 : wrapped;
};

/** from 到 to 的短弧，带正负；正好半圈往数值增大的一边 */
export const shortestTurn = (from: number, to: number): number => {
  const forward = wrapTurn(to - from);
  return forward <= TURN_DEGREES / 2 ? forward : clean(forward - TURN_DEGREES);
};

/** from 转到 to 一共转多少度，带正负，含多转的整圈 */
export const rotaryTravel = (from: number, to: number, approach: RotaryApproach = SHORTEST): number => {
  const short = shortestTurn(from, to);
  const direction = approach.direction || (short < 0 ? -1 : 1);
  let ahead = wrapTurn(direction * (to - from));
  if (ahead > TURN_DEGREES - AT_TARGET_DEGREES) ahead -= TURN_DEGREES;
  return clean(direction * (ahead + TURN_DEGREES * (approach.turns ?? 0)));
};

/** 多圈的读数、累计角度离目标还差多少（不分方向） */
export const rotaryDistance = (from: number, to: number): number => Math.abs(shortestTurn(from, to));

/** 数值增大时俯视往哪边转：1 顺时针，-1 逆时针。界面上的 ↺ ↻ 按它换算 */
export const clockwiseSign = (controlType: ControlType, modelRunDirection: number | undefined): 1 | -1 =>
  controlType === "multiPointSwing" || modelRunDirection === 2 ? -1 : 1;

/** 转角里有几个整圈；离整圈不到 1° 的按到了算 */
const wholeTurns = (total: number): number => {
  const turns = Math.floor(total / TURN_DEGREES);
  return total - turns * TURN_DEGREES > TURN_DEGREES - AT_TARGET_DEGREES ? turns + 1 : turns;
};

/**
 * 从 from 一共转 travel 度，拆成目标、方向和圈数；rotaryTravel(from, target, approach) 仍是 travel。
 * 不到半圈的写短弧，前面的位姿改了以后仍走近的那边。
 */
export const splitTravel = (from: number, travel: number): { target: number; approach: RotaryApproach } => {
  const total = Math.abs(travel);
  const turns = wholeTurns(total);
  const direction = travel < 0 ? -1 : 1;
  const short = turns === 0 && (total < TURN_DEGREES / 2 || travel === TURN_DEGREES / 2);
  return {
    target: wrapTurn(from + travel),
    approach: short ? SHORTEST : turns > 0 ? { direction, turns } : { direction },
  };
};

/** 下发给 C++、PLC 的一次转动：position = 目标角度 + 360 × 圈数 */
export type TurnCommand = { direction: MoveDirection; position: number };

/**
 * 从 from 一共转 travel 度，换成下发的方向和位置。角度先取整到 0.1° 再收进 0–360，
 * 反过来 359.96° 会变成 360.0，被当成多转一圈。不到 1° 的走就近，读数差一点也不会转出一整圈。
 */
export const turnCommand = (from: number, travel: number): TurnCommand => {
  const target = wrapTurn(roundProjectCoordinate(from + travel));
  const total = Math.abs(travel);
  if (total <= AT_TARGET_DEGREES) return { direction: 0, position: target };
  return {
    direction: travel > 0 ? 1 : 2,
    position: roundProjectCoordinate(target + TURN_DEGREES * wholeTurns(total)),
  };
};

/** PLC 收到后从实际位置 from 会转多少度，带正负。准备预览和用例按它回放 */
export const turnCommandTravel = (from: number, { direction, position }: TurnCommand): number =>
  direction === 0
    ? shortestTurn(from, position)
    : rotaryTravel(from, position, {
        direction: direction === 1 ? 1 : -1,
        turns: Math.floor(position / TURN_DEGREES + 1e-9),
      });

/** 离“差 1° 不到一圈”这个分界太近时，两边读数差一点就会差一圈 */
const TURN_GUARD_DEGREES = 0.2;

/** 这个转角 PLC 可能多转或少转一圈，不能发 */
export const isUncertainTurn = (travel: number): boolean =>
  Math.abs((Math.abs(travel) % TURN_DEGREES) - (TURN_DEGREES - AT_TARGET_DEGREES)) <= TURN_GUARD_DEGREES;
