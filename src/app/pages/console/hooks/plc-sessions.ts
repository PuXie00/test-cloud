/**
 * 一台主控连着能用的这一段。断开过、状态不正常过，恢复后换新的 id。
 * 切过仿真、总停过、换了工程或 C++ 重连过，basis 也变：之前做的准备整个不能用了。
 */
export type PlcSession = { id: number; basis: string; simulation: boolean };

/** 能用的主控各自的会话；不能用的没有 */
export type PlcSessions = ReadonlyMap<number, PlcSession>;

export const NO_PLC_SESSIONS: PlcSessions = new Map();

let lastId = 0;

/** 能用的主控变了或 basis 变了才换；都没变时返回原来的对象 */
export const nextPlcSessions = (
  previous: PlcSessions,
  usable: readonly { plcId: number; simulation: boolean }[],
  basis: string,
): PlcSessions => {
  const next = new Map<number, PlcSession>();
  for (const { plcId, simulation } of usable) {
    const own = `${basis}/${simulation ? "仿真" : "实机"}`;
    const before = previous.get(plcId);
    next.set(plcId, before?.basis === own ? before : { id: ++lastId, basis: own, simulation });
  }
  const same = next.size === previous.size && [...next].every(([plcId, session]) => previous.get(plcId) === session);
  return same ? previous : next;
};

export type DeviceSessions = {
  /** 有能用的主控 */
  online: boolean;
  /**
   * 这些模型、电机所在主控的会话标识，拿它比较就知道中间有没有断过、切过仿真、总停过。
   * 有一台主控不能用时为 null。别的主控上线、掉线不影响。
   * 没绑电机的模型不知道归哪台主控，按全部能用的主控算。
   */
  keyOf: (deviceIds: Iterable<number>) => string | null;
  /** 这些设备所在主控现在的会话，准备时记下来 */
  of: (deviceIds: Iterable<number>) => PlcSessions;
  /** 全部能用的主控现在的会话 */
  current: PlcSessions;
  /** 有的主控在仿真、有的是实机 */
  isMixedSimulation: (deviceIds: Iterable<number>) => boolean;
  /** 去掉断开的主控上的设备：停止、取消这类指令带上它们，应答会算成失败。全都断开时原样返回 */
  reachable: (deviceIds: Iterable<number>) => number[];
  plcOf: (deviceId: number) => number | undefined;
};

export const deviceSessions = (
  sessions: PlcSessions, owners: ReadonlyMap<number, number>, disconnected: ReadonlySet<number> = new Set(),
): DeviceSessions => {
  const plcsOf = (deviceIds: Iterable<number>): Set<number> => new Set([...deviceIds].flatMap((deviceId) => {
    const plcId = owners.get(deviceId);
    return plcId === undefined ? [...sessions.keys()] : [plcId];
  }));
  return {
    online: sessions.size > 0,
    current: sessions,
    plcOf: (deviceId) => owners.get(deviceId),
    isMixedSimulation: (deviceIds) => {
      const modes = new Set<boolean>();
      for (const deviceId of deviceIds) {
        const session = sessions.get(owners.get(deviceId) ?? -1);
        if (session) modes.add(session.simulation);
      }
      return modes.size > 1;
    },
    reachable: (deviceIds) => {
      const all = [...deviceIds];
      const connected = all.filter((deviceId) => !disconnected.has(owners.get(deviceId) ?? -1));
      return connected.length > 0 ? connected : all;
    },
    keyOf: (deviceIds) => {
      const plcIds = plcsOf(deviceIds);
      if (plcIds.size === 0 || [...plcIds].some((plcId) => !sessions.has(plcId))) return null;
      return [...plcIds].map((plcId) => `${plcId}:${sessions.get(plcId)!.id}`).sort().join(",");
    },
    of: (deviceIds) => {
      const plcIds = plcsOf(deviceIds);
      return new Map([...sessions].filter(([plcId]) => plcIds.has(plcId)));
    },
  };
};

export const NO_DEVICE_SESSIONS: DeviceSessions = deviceSessions(NO_PLC_SESSIONS, new Map());

/** 准备之后切过仿真、总停过或换过工程。只是掉线、重连不算 */
export const isPreparationStale = (prepared: PlcSessions, now: PlcSessions): boolean =>
  [...prepared].some(([plcId, session]) => {
    const current = now.get(plcId);
    return current !== undefined && current.basis !== session.basis;
  });

/** 模型、电机 id → 所在主控。电机按配置，模型按它绑的电机（同一个模型只能绑同一台主控的电机） */
export const deviceOwnersOf = (
  motors: readonly { id: number; plcId: number; controlledObjectId: number | null }[],
): ReadonlyMap<number, number> => {
  const owners = new Map<number, number>();
  for (const motor of motors) {
    owners.set(motor.id, motor.plcId);
    if (motor.controlledObjectId !== null && !owners.has(motor.controlledObjectId)) {
      owners.set(motor.controlledObjectId, motor.plcId);
    }
  }
  return owners;
};
