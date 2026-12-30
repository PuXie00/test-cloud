import { isUncertainTurn } from "../rotary-travel";
import { moveRunsOf } from "./move-commands";
import { objectAxisMotions, type ResolvedActionSequence } from "./resolve-sequence";

/**
 * 发出去会转错的转动，返回给操作员看的原因；都能发时为 null。
 * 只有非强制里离整圈差 1° 上下的：PLC 可能多转或少转一圈。强制的方向和圈数都在曲线里，不会错。
 */
export const uncertainRotaryMotion = (
  resolved: ResolvedActionSequence,
  forced: boolean,
  nameOf: (objectId: number) => string,
): string | null => {
  if (forced) return null;
  for (const [objectId, axes] of resolved.rotaryAxesByObject ?? []) {
    const segments = resolved.segments.filter((segment) => segment.objectId === objectId);
    for (const axis of axes) {
      // 中间不停的几段合成一条 Move，按总转角看
      if (moveRunsOf(objectAxisMotions(segments, axis)).some((run) => isUncertainTurn(run[run.length - 1]!.to - run[0]!.from))) {
        return `「${nameOf(objectId)}」有一段差 1° 转满整圈，可能多转或少转一圈，请把目标改开 1°`;
      }
    }
  }
  return null;
};
