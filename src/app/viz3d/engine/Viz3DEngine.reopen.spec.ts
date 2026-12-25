// @vitest-environment jsdom
import { EngineStore } from "@babylonjs/core/Engines/engineStore";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultSavedView } from "@/app/project/saved-view";
import { SceneManager } from "./SceneManager";
import { Viz3DEngine } from "./Viz3DEngine";

// jsdom 没有 WebGL。仅替换回退设备，实际创建场景、网格和各格相机。
vi.mock("@babylonjs/core/Engines/engine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine");
  return { Engine: class extends NullEngine {
    constructor() { super(); }
    override runRenderLoop() {}
  } };
});

let engine: Viz3DEngine;
let canvas: HTMLCanvasElement;

beforeEach(() => {
  engine = new Viz3DEngine();
  canvas = document.createElement("canvas");
  vi.spyOn(SceneManager.prototype, "attachEnvironment").mockImplementation(() => {});
});

afterEach(() => {
  engine.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("WebGPU 申请设备失败后回退，恢复网格和方位导航，释放失败的引擎", async () => {
  const initialCount = EngineStore.Instances.length;
  vi.stubGlobal("navigator", {
    userAgent: navigator.userAgent,
    gpu: { getPreferredCanvasFormat: () => "bgra8unorm", requestAdapter: async () => ({}) },
  });
  const error = new Error("device unavailable");
  const init = vi.spyOn(WebGPUEngine.prototype, "initAsync").mockRejectedValue(error);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  engine.mount(canvas);
  engine.restoreProjectView(canvas, { ...createDefaultSavedView(), gridSize: 40 });

  await vi.waitFor(() => expect(engine.getViewportState()?.layout).toBe("single"));
  expect(init).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("WebGL"), error);
  expect(EngineStore.Instances).toHaveLength(initialCount + 1);
  expect(engine.getGridSize()).toBe(40);
  const orientation = vi.fn();
  const off = engine.observeCellOrientation("main", orientation);
  expect(orientation).toHaveBeenCalled();
  off();
});

it("首次启动失败后，重开同一工程能在原画布重试，正常重开不重建场景", async () => {
  const error = new Error("temporary failure");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const bootstrap = vi.spyOn(engine as unknown as { bootstrapCore(): Promise<void> }, "bootstrapCore")
    .mockRejectedValueOnce(error);
  const ready = vi.fn();
  engine.events.on("ready", ready);
  const view = createDefaultSavedView();
  engine.mount(canvas);
  engine.restoreProjectView(canvas, view);
  await vi.waitFor(() => expect(engine.getCanvasDocument()).toBeNull());
  expect(log).toHaveBeenCalledWith(expect.stringContaining("bootstrap failed"), error);

  engine.restoreProjectView(canvas, { ...view, gridSize: 0 });
  await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
  expect(engine.getGridSize()).toBe(0);
  engine.restoreProjectView(canvas, view);
  expect(engine.getGridSize()).toBe(20);
  expect(bootstrap).toHaveBeenCalledTimes(2);
});
