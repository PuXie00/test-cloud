// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExternalSignalRule, SignalRuleSet, SignalTrigger } from "@shared/external-signals";
import { isSignalRuleSet } from "@shared/external-signals";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { assertProjectDocumentStructure } from "@/app/project/project-document-assert";
import type { ProjectDocument } from "@/app/project/project-document-types";
import { beginAllStop, executionGeneration } from "@/app/pages/console/hooks/all-stop-generation";
import { allocateSignalRuleId, useExternalSignals, useSignalExecutor } from "@/app/pages/console/hooks/external-signals";
import { ExternalSignalsProvider } from "@/app/pages/console/hooks/external-signals-provider";
import { testSessions } from "@/app/pages/console/hooks/plc-sessions.fixture";

const target = { programId: "p", chapterId: "c", entryId: "e2", sequenceId: 7 };
const rule: ExternalSignalRule = {
  type: "timecode", condition: { timecode: "01:57:00:03", fps: 24 }, ruleId: 1, enabled: true, target,
};
const plc = testSessions({ 1: [1] }, { 1: {} });
let doc: ProjectDocument;
let controllerOpen: Promise<unknown>;
const openAck = (projectId = "show", ruleSetId = "file-1") => ({
  success: true, data: [{ deviceId: 11, version: 0, proVerify: 0 }, { projectId, ruleSetId }],
});
let locked = false;
let standby = false;
let canRun = true;
let hit: (event: SignalTrigger) => void;
let connect: (connected: boolean) => void;
const send = vi.fn(async ({ ruleSetId }: SignalRuleSet) => ({ success: true, data: [{ ruleSetId }] }));
const go = vi.fn(async () => ({ status: "started" as const }));
const update = vi.fn((_label: string, updater: (doc: ProjectDocument) => ProjectDocument) => {
  try {
    doc = updater(doc);
    return { ok: true, changed: true };
  } catch (cause) {
    return { ok: false, changed: false, reason: (cause as Error).message };
  }
});

vi.mock("@/app/auth/use-auth", () => ({ useAuth: () => ({ user: { id: "u" }, isAuthenticated: true }) }));
vi.mock("@/app/auth/permissions", () => ({ usePermissions: () => ({ can: (id: string) => canRun || id !== "control.run" }) }));
vi.mock("@/app/hot-standby/ha-state-provider", () => ({ useHaState: () => ({ enabled: true, role: standby ? "standby" : "primary" }) }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { document: doc }, controllerOpen, runTrackedDocumentUpdate: update }) }));
vi.mock("@/app/pages/console/components/login-overlay/console-login-context", () => ({ useConsoleLogin: () => ({ switchUserOpen: false }) }));
vi.mock("@/app/pages/console/hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: "rehearsal", isLocked: locked }) }));
vi.mock("@/app/pages/console/hooks/use-program", () => ({ useProgram: () => ({ program: { id: "p" }, currentChapterId: "c" }) }));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({ usePlcSessions: () => plc }));
vi.mock("@/app/pages/console/hooks/use-executor-slots", () => ({
  useExecutorSlots: () => ({ faderSlots: [{
    chapterId: "c", entryId: "e2", sequence: { id: 7 }, phase: "ready",
    members: [1], readySessions: plc.current, readyConfirmation: { stopGeneration: executionGeneration() },
  }] }),
}));

beforeEach(() => {
  locked = standby = false;
  canRun = true;
  controllerOpen = Promise.resolve(openAck());
  doc = createEmptyDocument({ id: "show", name: "演出", author: "test" });
  doc.motion.actionSequences = [{ id: 7, name: "升台" }] as ProjectDocument["motion"]["actionSequences"];
  doc.motion.programs = [{ id: "p", name: "节目", chapters: [{ id: "c", name: "序幕", items: [
    { kind: "sequence", entryId: "e1", refId: 7, channelIndex: 1 },
    { kind: "sequence", entryId: "e2", refId: 7, channelIndex: 1, runOptions: { reverse: true } },
  ] }] }];
  doc.rules.externalSignals = [rule, { ...rule, ruleId: 2, enabled: false }];
  vi.stubGlobal("csocketApi", {
    setSignalRules: send,
    onSignalTrigger: (cb: typeof hit) => { hit = cb; return () => {}; },
    onSignalConnection: (cb: typeof connect) => { connect = cb; return () => {}; },
    getSignalConnected: async () => true,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const render = () => renderHook(() => {
  useSignalExecutor(go);
  return useExternalSignals();
}, { wrapper: ExternalSignalsProvider });
const flush = () => act(async () => {});
const fileHit = (messageId = "hit", ruleSetId = "file-1"): SignalTrigger => ({
  ruleSetId, projectId: "show", messageId, ruleId: 1, timestamp: Date.now(),
});
const event = (i = 0, messageId = "hit"): SignalTrigger => ({
  ruleSetId: send.mock.calls[i][0].ruleSetId, projectId: "show", messageId, ruleId: 1, timestamp: Date.now(),
});

it("独立分配整数编号，兼容旧工程并拒绝重复编号、非法条件与泄漏本地绑定的报文", () => {
  expect(allocateSignalRuleId([])).toBe(1);
  expect(allocateSignalRuleId([{ ruleId: 2 }, { ruleId: 9 }])).toBe(10);
  expect(allocateSignalRuleId([{ ruleId: 65535 }, { ruleId: 1 }])).toBe(2);
  const data = createEmptyDocument({ id: "show", name: "演出", author: "test" });
  expect(() => assertProjectDocumentStructure(data)).not.toThrow();
  data.rules.externalSignals = [rule];
  expect(() => assertProjectDocumentStructure(JSON.parse(JSON.stringify(data)))).not.toThrow();
  expect(isSignalRuleSet({ ruleSetId: "s", rules: [rule] })).toBe(false);
  for (const value of [rule, { ...rule, ruleId: 0 }, { ...rule, ruleId: "2" },
    { ...rule, ruleId: 65536 }, { ...rule, ruleId: 2, condition: { timecode: "00:00:00:24", fps: 24 } }]) {
    expect(() => assertProjectDocumentStructure({ ...data, rules: { rules: [], externalSignals: [rule, value] } })).toThrow();
  }
});

it.each([false, true])("打开无配置工程不发空表，弹窗、总停和重开都保持空闲（显式空数组 %s）", async explicit => {
  if (explicit) doc.rules.externalSignals = [];
  else delete doc.rules.externalSignals;
  const { result, rerender } = render();
  await flush();
  act(() => result.current.setOpen(true));
  act(() => { beginAllStop()(); result.current.retry(); });
  controllerOpen = Promise.resolve({ success: true });
  rerender();
  await flush();
  expect(result.current.status).toBe("idle");
  expect(result.current.error).toBe("");
  expect(send).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
});

it("打开非空工程直接接收本次工程自读批次，等价的文档更新不重发", async () => {
  const { result, rerender } = render();
  await flush();
  expect(result.current.status).toBe("synced");
  doc.rules.externalSignals = structuredClone(doc.rules.externalSignals);
  rerender();
  await act(async () => {
    hit(fileHit("rejected", "wrong"));
    hit({ ...fileHit("disabled"), ruleId: 2 });
    hit(fileHit());
    hit(fileHit());
  });
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith(target, expect.objectContaining({ ruleSetId: "file-1" }));
  expect(send).not.toHaveBeenCalled();
});

it("同一工程重开时只接受新打开请求的批次，旧应答迟到无效", async () => {
  let release!: (ack: unknown) => void;
  controllerOpen = new Promise(resolve => { release = resolve; });
  const { result, rerender } = render();
  await flush();
  expect(result.current.status).toBe("idle");
  await act(async () => { hit(fileHit("before")); });
  controllerOpen = Promise.resolve({ ok: true, data: openAck("show", "new") });
  rerender();
  await flush();
  await act(async () => { release(openAck()); });
  await act(async () => { hit(fileHit("stale")); hit(fileHit("current", "new")); });
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith(target, expect.objectContaining({ ruleSetId: "new" }));
  expect(send).not.toHaveBeenCalled();
});

it.each([
  { success: true, data: [{ deviceId: 11, version: 0, proVerify: 0 }] },
  { ...openAck(), success: false },
  openAck("another"),
  openAck("show", ""),
])("打开回执未确认当前工程的规则时保持待确认，不自动尝试写入 %#", async ack => {
  controllerOpen = Promise.resolve(ack);
  const { result } = render();
  await flush();
  await act(async () => { hit(fileHit()); beginAllStop()(); });
  expect(result.current.status).toBe("idle");
  expect(send).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
});

it("首次配置才全量同步，包含停用项，绑定只留前端，关弹窗仍可执行", async () => {
  const initial = doc.rules.externalSignals!;
  delete doc.rules.externalSignals;
  const { result, rerender } = render();
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(result.current.apply(initial)).toBeNull();
  rerender();
  await flush();
  expect(result.current.status).toBe("synced");
  const set = send.mock.calls[0][0];
  expect(isSignalRuleSet(set)).toBe(true);
  expect(set.rules.map(row => [row.ruleId, row.enabled])).toEqual([[1, true], [2, false]]);
  act(() => result.current.setOpen(true));
  expect(result.current.targets.map(item => [item.channel, item.order, item.state]))
    .toEqual([["F2", 1, "非当前项"], ["F2", 2, "已准备"]]);
  act(() => result.current.setOpen(false));
  rerender();
  const e = event();
  await act(async () => {
    hit({ ...e, projectId: undefined });
    hit({ ...e, projectId: "wrong" });
    hit({ ...e, ruleId: 2 });
    hit({ ...e, ruleSetId: "wrong" });
    hit(e);
    hit(e);
  });
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith(target, e);
  expect(result.current.last[1].status).toBe("started");
  expect(send).toHaveBeenCalledTimes(1);
});

it("未确认、批次不符、断线及总停时拒绝命中，重试后只接受新批次", async () => {
  controllerOpen = Promise.resolve({ success: true });
  let confirm!: () => void;
  send.mockImplementationOnce(() => new Promise(resolve => {
    confirm = () => resolve({ success: true, data: [{ ruleSetId: "wrong" }] });
  }));
  const { result } = render();
  await flush();
  await act(async () => { result.current.retry(); });
  await act(async () => { hit(event()); confirm(); });
  expect(result.current.status).toBe("error");
  await act(async () => { hit(event()); result.current.retry(); });
  expect(result.current.status).toBe("synced");
  await act(async () => { connect(false); hit(event(1)); connect(true); });
  expect(event(1).ruleSetId).not.toBe(event(2).ruleSetId);
  await act(async () => { hit(event(1)); });
  let finish!: () => void;
  await act(async () => { finish = beginAllStop(); hit(event(2)); });
  try {
    await act(async () => { hit(event(3)); });
    expect(go).not.toHaveBeenCalled();
  } finally { finish(); }
  await act(async () => { hit(event(3, "next")); });
  expect(go).toHaveBeenCalledTimes(1);
});

it("等待上一批回执时发生配置替换，忽略迟到回执并串行同步最新绑定", async () => {
  let confirm!: () => void;
  send.mockImplementationOnce(({ ruleSetId }) => new Promise(resolve => {
    confirm = () => resolve({ success: true, data: [{ ruleSetId }] });
  }));
  const { result, rerender } = render();
  await flush();
  await act(async () => { result.current.retry(); });
  doc.rules.externalSignals = [{ ...rule, target: { ...target, entryId: "e1" } }];
  rerender();
  await flush();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { confirm(); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(result.current.status).toBe("synced");
  await act(async () => { hit(event()); hit(event(1)); });
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ ...target, entryId: "e1" }, expect.any(Object));
});

it("更换绑定后轮换批次，删除目标按停用同步并保留引用，删空发送空表", async () => {
  const { result, rerender } = render();
  await flush();
  const rebound = { ...rule, target: { ...target, entryId: "e1" } };
  expect(result.current.apply([rebound])).toBeNull();
  expect(doc.rules.externalSignals).toEqual([rebound]);
  rerender();
  await flush();
  expect(event().ruleSetId).not.toBe(fileHit().ruleSetId);
  await act(async () => { hit(fileHit()); });
  expect(go).not.toHaveBeenCalled();
  doc.motion = { ...doc.motion, programs: [] };
  rerender();
  await flush();
  expect(send.mock.calls[1][0].rules[0].enabled).toBe(false);
  expect(result.current.rules[0]).toEqual(rebound);
  expect(result.current.apply([rebound])).toContain("失效");
  expect(result.current.apply([])).toBeNull();
  rerender();
  await flush();
  expect(send.mock.calls[2][0].rules).toEqual([]);
  expect(result.current.status).toBe("idle");
  await act(async () => { connect(false); connect(true); beginAllStop()(); });
  expect(send).toHaveBeenCalledTimes(3);
});

it("主动清空收到未知操作仍提示失败，只在重试确认后回到未配置", async () => {
  const { result, rerender } = render();
  await flush();
  send.mockImplementationOnce(async () => ({ success: false, message: "未知操作 Signal|setRules", data: [] }));
  expect(result.current.apply([])).toBeNull();
  rerender();
  await flush();
  expect(send.mock.calls[0][0].rules).toEqual([]);
  expect(result.current.status).toBe("error");
  expect(result.current.error).toBe("未知操作 Signal|setRules");
  await act(async () => { hit(fileHit()); result.current.retry(); });
  expect(go).not.toHaveBeenCalled();
  expect(send.mock.calls[1][0].rules).toEqual([]);
  expect(result.current.status).toBe("idle");
  expect(result.current.error).toBe("");
});

it("重新接管同一工程时不复用最初的打开批次", async () => {
  const { rerender } = render();
  await flush();
  standby = true;
  rerender();
  standby = false;
  rerender();
  await flush();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { hit(fileHit()); hit(event()); });
  expect(go).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith(target, expect.objectContaining({ ruleSetId: event().ruleSetId }));
});

it("锁屏、无权限和备机均不启动，切换工程后旧事件无效", async () => {
  const { result, rerender } = render();
  await flush();
  locked = true;
  rerender();
  await act(async () => { hit(fileHit()); });
  expect(result.current.last[1].reason).toContain("锁定");
  locked = false;
  canRun = false;
  rerender();
  await act(async () => { hit(fileHit("second")); });
  expect(result.current.last[1].reason).toContain("权限");
  canRun = true;
  standby = true;
  rerender();
  await act(async () => { hit(fileHit("third")); });
  standby = false;
  doc.meta.id = "new";
  controllerOpen = Promise.resolve(openAck("new", "file-2"));
  rerender();
  await flush();
  await act(async () => { hit(fileHit("fourth")); hit(fileHit("wrong-project", "file-2")); });
  expect(go).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
