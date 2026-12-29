// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAiHttpServer } from "../electron/ai-server/http";
import { AiBridgeStore } from "../electron/ai-server/store";
import type { AiWriteRequest, AiWriteResult } from "../shared/ai-bridge/types";
import { useAiConsoleGuard, useAiWriteHandler } from "../src/app/ai-bridge/use-ai-write-handler";
import { TestPermissionsProvider } from "../src/app/auth/permissions";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "../src/app/project/install-memory-project-api";
import { ProjectProvider } from "../src/app/project/project-provider";
import { toDocumentLike } from "../src/app/project/project-ipc";
import { GZ_2025_RECORD } from "../src/app/project/test-fixtures";
import { useProject } from "../src/app/project/use-project";

vi.mock("sonner", () => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const empty = (name: string) => ({ name, trajectoryMode: false, blocks: [], segments: [] });
const create: AiWriteRequest = { kind: "create-templates", templates: [empty("开场"), empty("收尾")] };
const update: AiWriteRequest = {
  kind: "update-templates", templates: [{ id: 1, ...empty("A") }, { id: 2, ...empty("B") }],
};
const remove: AiWriteRequest = { kind: "delete-templates", ids: [1, 2] };
const query: AiWriteRequest = { kind: "query-templates", ids: [2, 1] };

const open = async () => {
  let handler: (request: AiWriteRequest) => AiWriteResult | Promise<AiWriteResult>;
  window.aiBridgeApi = {
    publish: vi.fn(),
    onWriteRequest: next => {
      handler = next;
      return () => {};
    },
  };
  const guard = { show: false, occupied: vi.fn((_id: number) => false) };
  const { result } = renderHook(() => {
    useAiConsoleGuard(guard);
    useAiWriteHandler();
    return useProject();
  }, {
    wrapper: ({ children }: { children: ReactNode }) =>
      <TestPermissionsProvider permissions={["action.edit"]}><ProjectProvider>{children}</ProjectProvider></TestPermissionsProvider>,
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => { await result.current.openProject(GZ_2025_RECORD.folderName); });
  const send = async (request: AiWriteRequest) => {
    let response!: AiWriteResult;
    await act(async () => { response = await handler(request); });
    return response;
  };
  return { result, send, guard, dispatch: (req: AiWriteRequest) => handler(req) };
};

beforeEach(() => {
  installMemoryProjectAPI();
  window.csocketApi = { openProject: async () => ({ ok: true, data: { success: true } }) } as unknown as Window["csocketApi"];
});

afterEach(() => {
  cleanup();
  uninstallMemoryProjectAPI();
  delete window.aiBridgeApi;
  Reflect.deleteProperty(window, "csocketApi");
});

describe("AI 模板请求与工程同步提交", () => {
  it("通过实际 HTTP 路由创建、立即回查、更新、删除，整批失败不会泄漏部分数据", async () => {
    const { send, result } = await open();
    const store = new AiBridgeStore();
    const revision = result.current.getCurrentRevision();
    store.applyRenderer({
      type: "config",
      data: {
        document: toDocumentLike(result.current.getCurrentDocument()!), revision, dirty: false,
        names: { objects: {}, motors: {}, sequences: {}, plcs: {} },
      },
    });
    const server = createAiHttpServer(store, { request: send });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("未能启动测试接口");
      const root = `http://127.0.0.1:${address.port}/api/current-project/action-templates`;
      const post = (suffix: string, body: unknown) => fetch(root + suffix, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const created = await post("", { templates: [empty("入场"), empty("退场")] });
      expect(created.status).toBe(201);
      expect(await created.json()).toEqual([1, 2]);
      const a = { id: 1, ...empty("入场") };
      const b = { id: 2, ...empty("退场") };
      const changed = { ...a, name: "开场" };
      // 实际工程已推进，GET 配置快照还没刷新。显式旧版本必须拒绝，随后无版本写入可接续。
      expect((await post("/delete", { ids: [1], revision })).status).toBe(409);
      const failed = await post("/update", { templates: [changed, { ...b, name: "开场" }] });
      expect(failed.status).toBe(422);
      expect(await failed.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(await (await post("/query", { ids: [2, 1] })).json()).toEqual([b, a]);
      expect((await post("/update", { templates: [changed] })).status).toBe(204);
      expect((await post("/delete", { ids: [1, 99] })).status).toBe(404);
      expect(await (await post("/query", { ids: [1, 2] })).json()).toEqual([changed, b]);
      expect((await post("/delete", { ids: [1, 2] })).status).toBe(204);
      expect(result.current.getCurrentDocument()!.motion.actionSequences).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("一次写入只推进一个版本，查询可立即读到同一事件内的结果，旧版本重试不会再创建", async () => {
    const { result, send, dispatch } = await open();
    const { documentRevision, getCurrentDocument } = result.current;
    const revision = documentRevision.value;
    const projectId = getCurrentDocument()!.meta.id;
    const request = { ...create, revision, projectId };
    await act(async () => {
      expect(await dispatch(request)).toEqual({ ok: true, kind: "create-templates", ids: [1, 2], committedRevision: revision + 1 });
      expect(await dispatch(query)).toMatchObject({ ok: true, templates: [{ id: 2, name: "收尾" }, { id: 1, name: "开场" }] });
      expect(await dispatch(request)).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    });
    expect(result.current.documentRevision).toMatchObject({ value: revision + 1, origin: "ai" });
    expect(result.current.isDirty).toBe(true);
    expect(await send({ ...update, projectId: "elsewhere", revision: revision + 1 })).toMatchObject({ code: "VERSION_CONFLICT" });
    expect((await send({ ...update, projectId, revision: revision + 1 })).ok).toBe(true);
    expect(await send(query)).toMatchObject({ templates: [{ name: "B" }, { name: "A" }] });
    expect(result.current.documentRevision.value).toBe(revision + 2);
    expect((await send(update)).ok).toBe(true);
    expect(result.current.documentRevision.value).toBe(revision + 2);
    expect((await send(remove)).ok).toBe(true);
    expect(result.current.documentRevision.value).toBe(revision + 3);
    expect(await send(query)).toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    expect(getCurrentDocument()!.motion.actionSequences).toEqual([]);
  });

  it("不向演出模式写入，查询仍可用，拒绝非法批次保持工程干净", async () => {
    const { result, send, guard } = await open();
    const before = result.current.getCurrentDocument();
    expect(await send({ kind: "create-templates", templates: [empty("合法"), empty(" ")] })).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(result.current.getCurrentDocument()).toBe(before);
    expect(result.current.isDirty).toBe(false);
    expect((await send(create)).ok).toBe(true);
    guard.show = true;
    for (const request of [create, update, remove]) {
      expect(await send(request)).toMatchObject({ ok: false, code: "SHOW_MODE" });
    }
    expect((await send(query)).ok).toBe(true);
  });

  it.each(["推子槽占用", "正在运行", "草稿", "属性事务"])("遇到%s拒绝整批更新和删除，其他编号仍可用", async reason => {
    const { result, send, guard } = await open();
    expect((await send(create)).ok).toBe(true);
    act(() => {
      if (reason === "推子槽占用") guard.occupied.mockImplementation(id => id === 2);
      if (reason === "正在运行") result.current.setRunningSequenceIds(new Set([2]));
      if (reason === "草稿") result.current.registerSequenceDraftRecovery({
        capture: () => [{ sequenceId: 2, base: {}, draft: {} }], restore: vi.fn(),
      });
      if (reason === "属性事务") result.current.beginTrackedEdit("panel", "编辑");
    });
    const before = result.current.getCurrentDocument();
    const revision = result.current.documentRevision;
    for (const request of [update, remove]) {
      expect(await send(request)).toMatchObject({ ok: false, code: "BUSY" });
      expect(result.current.getCurrentDocument()).toBe(before);
      expect(result.current.documentRevision).toBe(revision);
    }
    if (reason === "属性事务") act(() => { result.current.cancelTrackedEdit("panel"); });
    // 随批带回但内容没变的 2 号不应触发推子锁、运行锁或草稿锁。
    const mixed = await send({ kind: "update-templates", templates: [
      { id: 1, ...empty("新开场") }, { id: 2, ...empty("收尾") },
    ] });
    expect(mixed.ok).toBe(true);
    expect(result.current.getCurrentDocument()!.motion.actionSequences[1]).toBe(before!.motion.actionSequences[1]);
    expect(await send(query)).toMatchObject({ templates: [{ name: "收尾" }, { name: "新开场" }] });
  });
});
