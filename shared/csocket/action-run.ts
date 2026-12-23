/** Info|act 的动作状态。回轨迹阶段正在从当前位置运行到轨迹帧。 */
export const ACTION_RUN_STATE = { preparing: 1, transition: 2, running: 4 } as const

/** 准备阶段也有上报，只有回轨迹和运行中的上报才表示动作已执行。 */
export const isActionInMotion = (
  state: unknown,
): state is typeof ACTION_RUN_STATE.transition | typeof ACTION_RUN_STATE.running =>
  state === ACTION_RUN_STATE.transition || state === ACTION_RUN_STATE.running

/** 约每 50ms 上报一次，超过这段时间未再上报视为静默。 */
export const ACTION_RUN_STALE_MS = 1000
