import { deviceSessions, type DeviceSessions, type PlcSession } from "./plc-sessions";

/**
 * 测试用的各主控会话。devices 是每台主控上的模型和电机；usable 是能用的主控，没写的不能用。
 * disconnected 是断开的主控，停止类指令不发给它们。
 */
export const testSessions = (
  devices: Record<number, readonly number[]>,
  usable: Record<number, Partial<PlcSession>>,
  disconnected: readonly number[] = [],
): DeviceSessions => deviceSessions(
  new Map(Object.entries(usable).map(([plcId, session]) => [
    Number(plcId), { id: Number(plcId), basis: "a", simulation: false, ...session },
  ])),
  new Map(Object.entries(devices).flatMap(([plcId, ids]) => ids.map((id) => [id, Number(plcId)] as const))),
  new Set(disconnected),
);
