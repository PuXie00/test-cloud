import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AiConfigPayload, AiWriteRequest, AiWriteResult } from "../shared/ai-bridge/types";
import type { ProjectDocumentLike } from "../shared/project/types";
import { createAiHttpServer } from "../electron/ai-server/http";
import { AiBridgeStore } from "../electron/ai-server/store";

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };

const document: ProjectDocumentLike = {
  schemaVersion: "test",
  meta: {
    id: "p1",
    name: "演示",
    createdAt: "2026-01-01",
    modifiedAt: "2026-01-02",
    author: "me",
    wizard: { currentStep: "review" },
  },
  setup: {
    plcs: [{ id: 1, masterTypeId: "AC802_0", ip: "192.168.0.10" }],
    motors: [
      { id: 11, plcId: 1, controlledObjectId: 21, productModel: "HOIST" },
      { id: 12, plcId: 1, controlledObjectId: null, productModel: "HOIST" },
    ],
    controlledObjects: [
      { id: 21, name: "主幕", parentId: null },
      { id: 22, name: "侧幕", parentId: 21 },
    ],
  },
  motion: { actionSequences: [{ id: 5, name: "开场" }] },
  rules: { list: [] },
  view: { camera: { alpha: 1 } },
  snapshots: [{ big: true }],
};

const config: AiConfigPayload = {
  revision: 7,
  dirty: true,
  document,
  names: {
    plcs: { "1": "主控PLC-01" },
    motors: { "11": "Hoist-C-1", "12": "Hoist-C-2" },
    objects: { "21": "主幕", "22": "侧幕" },
    sequences: { "5": "开场" },
  },
};

describe("ai-server HTTP", () => {
  let store: AiBridgeStore;
  let server: http.Server;
  let port: number;
  const writes: AiWriteRequest[] = [];
  let writeResult: AiWriteResult = { ok: false, code: "NO_PROJECT", message: "没有打开的工程" };

  const request = (
    path: string,
    options: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {},
  ): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(options.body);
    });

  const templatesPath = "/api/current-project/action-templates";
  const post = (path: string, body: unknown, headers: http.OutgoingHttpHeaders = {}) =>
    request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  const getJson = async (path: string) => {
    const reply = await request(path);
    expect(reply.status).toBe(200);
    return JSON.parse(reply.body);
  };

  beforeAll(async () => {
    store = new AiBridgeStore();
    server = createAiHttpServer(store, {
      request: async (write) => {
        writes.push(write);
        return writeResult;
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    writes.length = 0;
    store.resetRenderer();
    store.applyStatus({ reset: true, connection: "idle" });
  });

  it("rejects a foreign Host header (DNS rebinding)", async () => {
    const reply = await request("/api/view", { headers: { Host: `evil.example:${port}` } });
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.body).code).toBe("FORBIDDEN_HOST");
    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("accepts localhost with the bound port", async () => {
    const reply = await request("/api/health", { headers: { Host: `localhost:${port}` } });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body).ok).toBe(true);
  });

  it("only accepts GET on read paths and 404s unknown paths", async () => {
    const post = await request("/api/view", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.allow).toBe("GET, HEAD");
    expect((await request("/api/nope")).status).toBe(404);
  });

  it("queries live templates in request order, without forwarding write fields", async () => {
    store.applyRenderer({ type: "config", data: config });
    const ids = [65535, 1, 65535];
    const templates = ids.map((id) => ({ id, name: "实时工程" }));
    writeResult = { ok: true, kind: "query-templates", templates };
    const reply = await post(templatesPath + "/query", { kind: "delete-templates", ids, revision: 4, projectId: "p2" });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual(templates);
    expect(writes).toEqual([{ kind: "query-templates", ids }]);
  });

  it("creates a batch and returns only allocated ids, with no synthetic version before the first snapshot", async () => {
    const templates = [{ name: "开场" }, { name: "上升" }];
    writeResult = { ok: true, kind: "create-templates", ids: [9, 10] };
    const created = await post(templatesPath, { templates });
    expect(created.status).toBe(201);
    expect(JSON.parse(created.body)).toEqual([9, 10]);
    expect(writes).toStrictEqual([{ kind: "create-templates", templates }]);
  });

  it("uses the operation in the path and fills only missing project and revision fields", async () => {
    store.applyRenderer({ type: "config", data: config });
    const templates = [{ id: 5, name: "上升" }];
    writeResult = { ok: true, kind: "update-templates" };
    const updated = await post(templatesPath + "/update", { templates, kind: "create-templates", revision: 0 });
    expect(updated).toMatchObject({ status: 204, body: "" });
    writeResult = { ok: true, kind: "delete-templates" };
    const deleted = await post(templatesPath + "/delete", { ids: [5, 6], projectId: "p2" });
    expect(deleted).toMatchObject({ status: 204, body: "" });
    writeResult = { ok: true, kind: "create-templates", ids: [7] };
    await post(templatesPath, { templates: [{ name: "落幕" }] });
    expect(writes).toStrictEqual([
      { kind: "update-templates", templates, projectId: "p1", revision: 0 },
      { kind: "delete-templates", ids: [5, 6], projectId: "p2", revision: 7 },
      { kind: "create-templates", templates: [{ name: "落幕" }], projectId: "p1", revision: 7 },
    ]);
  });

  it("returns validation issues without wrapping the renderer error", async () => {
    writeResult = {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "动作序列校验未通过",
      issues: [{ severity: "error", code: "limit-exceeded", message: "超限" }],
    };
    const rejected = await post(templatesPath, { templates: [{ name: "上升" }] });
    expect(rejected.status).toBe(422);
    expect(JSON.parse(rejected.body)).toEqual(writeResult);
  });

  it.each([
    ["TEMPLATE_NOT_FOUND", 404], ["TEMPLATE_IN_USE", 409], ["VERSION_CONFLICT", 409],
    ["INVALID_SEQUENCE", 400], ["FORBIDDEN", 403], ["NO_PROJECT", 409], ["BUSY", 409],
    ["RENDERER_UNAVAILABLE", 503], ["TIMEOUT", 504],
  ] as const)("maps %s to HTTP %i", async (code, status) => {
    writeResult = { ok: false, code, message: "无法删除" };
    const reply = await post(templatesPath + "/delete", { ids: [5] });
    expect(reply.status).toBe(status);
    expect(JSON.parse(reply.body)).toEqual(writeResult);
  });

  it("accepts only POST on the four exact paths and never falls back to creation", async () => {
    for (const path of ["/api/sequences", templatesPath + "/", templatesPath + "/upsert",
      templatesPath + "/update/..", templatesPath + "/%2e", "/other/.." + templatesPath]) {
      expect((await post(path, { templates: [{ name: "开场" }] })).status, path).toBeGreaterThanOrEqual(400);
    }
    for (const suffix of ["", "/query", "/update", "/delete"]) {
      const wrongMethod = await request(templatesPath + suffix);
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.allow).toBe("POST");
    }
    expect(writes).toEqual([]);
  });

  it("rejects invalid batches, ids and version fields before contacting the renderer", async () => {
    for (const body of [null, [], {}, { templates: [] }, { templates: [null] }, { templates: [[]] },
      { templates: [{ id: 5 }] }, { templates: [{ id: null }] }]) {
      expect((await post(templatesPath, body)).status).toBe(400);
    }
    for (const id of [0, -1, 65536, 2.5, "5", null, true]) {
      expect((await post(templatesPath + "/update", { templates: [{ id }] })).status).toBe(400);
      for (const suffix of ["/query", "/delete"]) {
        expect((await post(templatesPath + suffix, { ids: [1, id] })).status).toBe(400);
      }
    }
    for (const suffix of ["/query", "/delete"]) {
      expect((await post(templatesPath + suffix, { ids: [] })).status).toBe(400);
      expect((await post(templatesPath + suffix, { ids: 5 })).status).toBe(400);
    }
    expect((await post(templatesPath + "/update", { templates: [{ name: "没有编号" }] })).status).toBe(400);
    expect((await post(templatesPath + "/update", { templates: [] })).status).toBe(400);
    for (const revision of [-1, 1.5, "7", null, Number.MAX_SAFE_INTEGER + 1]) {
      expect((await post(templatesPath + "/delete", { ids: [5], revision })).status).toBe(400);
    }
    for (const projectId of ["", "   ", null, 1]) {
      expect((await post(templatesPath + "/delete", { ids: [5], projectId })).status).toBe(400);
    }
    expect(writes).toEqual([]);
  });

  it("protects template requests with Host, Origin, content type and body limits", async () => {
    const plainText = await post(templatesPath, "{}", { "Content-Type": "text/plain" });
    expect(plainText.status).toBe(415);

    const badJson = await post(templatesPath, "{oops");
    expect(badJson.status).toBe(400);
    expect(JSON.parse(badJson.body).code).toBe("INVALID_JSON");

    const badHost = await post(templatesPath + "/delete", { ids: [5] }, { Host: `evil.example:${port}` });
    expect(badHost.status).toBe(403);
    const foreign = await post(templatesPath + "/query", { ids: [5] }, { Origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    expect(JSON.parse(foreign.body).code).toBe("FORBIDDEN_ORIGIN");

    const tooLarge = await post(templatesPath, { pad: "x".repeat(2 * 1024 * 1024) });
    expect(tooLarge.status).toBe(413);

    expect(writes).toEqual([]);
  });

  it("allows live queries in show mode but blocks all mutations", async () => {
    store.applyRenderer({
      type: "console",
      data: {
        mode: "show",
        nav: "control",
        tab: null,
        selection: { objects: [], primaryObjectId: null, motors: [], treeFocus: null, sequence: null },
      },
    });
    for (const [suffix, body] of [
      ["", { templates: [{ name: "开场" }] }],
      ["/update", { templates: [{ id: 9 }] }],
      ["/delete", { ids: [9], kind: "query-templates" }],
    ] as const) {
      const reply = await post(templatesPath + suffix, body);
      expect(reply.status).toBe(409);
      expect(JSON.parse(reply.body).code).toBe("SHOW_MODE");
    }
    writeResult = { ok: true, kind: "query-templates", templates: [{ id: 9 }] };
    expect((await post(templatesPath + "/query", { ids: [9] })).status).toBe(200);
    expect(writes).toEqual([{ kind: "query-templates", ids: [9] }]);
  });

  it("serves the view pushed by the renderer", async () => {
    store.rendererConnected = true;
    store.applyRenderer({
      type: "page",
      data: {
        page: "console",
        path: "/console",
        ruleId: null,
        project: { id: "p1", name: "演示", folderName: "演示", dirty: true },
      },
    });
    store.applyRenderer({
      type: "console",
      data: {
        mode: "rehearsal",
        nav: "sequences",
        tab: "selection",
        selection: {
          objects: [{ id: 21, name: "主幕" }],
          primaryObjectId: 21,
          motors: [],
          treeFocus: null,
          sequence: { id: 5, name: "开场" },
        },
      },
    });

    const view = await getJson("/api/view");
    expect(view).toMatchObject({
      rendererConnected: true,
      page: "console",
      project: { name: "演示", dirty: true },
      console: { nav: "sequences", selection: { sequence: { id: 5, name: "开场" } } },
    });
  });

  it("strips view / snapshots / wizard from config by default", async () => {
    expect((await getJson("/api/config")).config).toBeNull();

    store.applyRenderer({ type: "config", data: config });
    const body = await getJson("/api/config");
    expect(body.revision).toBe(7);
    expect(body.dirty).toBe(true);
    expect(Object.keys(body.config).sort()).toEqual(["meta", "motion", "rules", "schemaVersion", "setup"]);
    expect(body.config.meta.wizard).toBeUndefined();
    expect(body.config.meta.name).toBe("演示");

    const sections = await getJson("/api/config?sections=setup,bogus");
    expect(Object.keys(sections.config).sort()).toEqual(["schemaVersion", "setup"]);

    const full = await getJson("/api/config?full=1");
    expect(full.config).toEqual(document);
  });

  it("joins live status with configured entities and names", async () => {
    store.applyRenderer({ type: "config", data: config });
    store.applyStatus({
      connection: "connected",
      upsert: {
        plcs: [
          {
            deviceId: 1,
            plcModel: 0,
            masterStatus: 1,
            simulationStatus: 0,
            busStatus: 1,
          },
        ],
        objects: [{ deviceId: 21, modelStatus: 17, virtualAxisHPosition: 1200 }],
        motors: [
          { deviceId: 11, axisStatus: 3, actualPosition: 10 },
          { deviceId: 99, axisStatus: 2 },
        ],
        actions: [
          { actionId: 5, state: 4, loopCount: 1, loopCountSet: 3, runTime: 120 },
          { actionId: 6, state: 2, loopCount: 1, loopCountSet: 1, runTime: 0 },
        ],
      },
    });

    const status = await getJson("/api/status");
    expect(status.connection).toBe("connected");
    expect(status.plcs).toEqual([
      expect.objectContaining({ id: 1, name: "主控PLC-01", ip: "192.168.0.10", live: true, masterStatus: 1 }),
    ]);
    expect(status.objects).toEqual([
      expect.objectContaining({
        id: 21,
        name: "主幕",
        live: true,
        status: "running",
        statusLabel: "运动",
        modelStatus: 17,
        virtualAxisHPosition: 1200,
      }),
      expect.objectContaining({ id: 22, name: "侧幕", parentId: 21, live: false, status: "offline" }),
    ]);
    expect(status.motors).toEqual([
      expect.objectContaining({ id: 11, name: "Hoist-C-1", objectId: 21, plcId: 1, statusLabel: "运动" }),
      expect.objectContaining({ id: 12, live: false, status: "offline", statusLabel: "离线" }),
      // 只在实时数据里出现的设备追加在后
      expect.objectContaining({ id: 99, name: null, live: true, status: "ready" }),
    ]);
    expect(status.actions).toEqual([
      {
        sequenceId: 5,
        name: "开场",
        state: 4,
        stateLabel: "运行中",
        loopCount: 1,
        loopCountSet: 3,
        runTime: 120,
      },
      expect.objectContaining({ sequenceId: 6, state: 2, stateLabel: "回轨迹中" }),
    ]);
  });

  it("filters status by kind and id", async () => {
    store.applyRenderer({ type: "config", data: config });
    const status = await getJson("/api/status?kinds=motors,objects&objects=22&motors=11");
    expect(Object.keys(status).sort()).toEqual(["connection", "motors", "objects", "updatedAt", "version"]);
    expect(status.objects.map((item: { id: number }) => item.id)).toEqual([22]);
    expect(status.motors.map((item: { id: number }) => item.id)).toEqual([11]);
  });

  it("answers 304 while unchanged and a new ETag after a change", async () => {
    const first = await request("/api/status");
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    const same = await request("/api/status", { headers: { "If-None-Match": etag } });
    expect(same.status).toBe(304);
    expect(same.body).toBe("");

    // 配置变化会改名称，状态版本也要跟着变
    store.applyRenderer({ type: "config", data: config });
    const changed = await request("/api/status", { headers: { "If-None-Match": etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
  });

  it("does not bump the status version for an empty clear", async () => {
    const before = store.version("status");
    store.applyStatus({ clear: ["motors"], connection: "idle" });
    expect(store.version("status")).toBe(before);
  });
});
