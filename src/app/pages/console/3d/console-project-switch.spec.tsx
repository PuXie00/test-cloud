// @vitest-environment jsdom
import { useLayoutEffect, useRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { getViz3DEngine } from "@/app/viz3d";
import { useExecutorSlots } from "../hooks/use-executor-slots";
import { ProgramScopedProviders } from "../program-scoped-providers";
import { useViz3DContext } from "./Viz3DProvider";

let projectId = "A";
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({ currentProject: { id: projectId } }),
}));
vi.mock("../hooks/use-program", () => ({
  useProgram: () => ({ program: { chapters: [] }, pageItems: { chapterId: "1", startIndex: 0, sequences: [] } }),
}));

// 与 ViewportSlot 一样在布局阶段挂载画布，保留旧工程普通 effect 晚于新画布挂载的时序。
function ProjectView() {
  const engine = useViz3DContext();
  const canvas = useRef<HTMLCanvasElement>(null);
  const { faderSlots: [first], setFaderValue } = useExecutorSlots();
  useLayoutEffect(() => {
    engine.mount(canvas.current!);
    return () => engine.unmount();
  }, [engine]);
  return <>
    <canvas ref={canvas} />
    <button onClick={() => setFaderValue(first.itemKey, 125)}>{first.faderValue}</button>
  </>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("工程 A → B → A 每次重置执行槽并启动新画布，离开控台才销毁 3D 引擎", async () => {
  const engine = getViz3DEngine();
  // jsdom 没有 WebGL，仅跳过图形资源初始化，保留引擎自己的异步挂载和 ready 通知。
  vi.spyOn(engine as unknown as { bootstrapCore(): Promise<void> }, "bootstrapCore").mockResolvedValue(undefined);
  const dispose = vi.spyOn(engine, "dispose");
  const ready = vi.fn();
  engine.events.on("ready", ready);
  const page = () => (
    <DisplayLengthUnitProvider>
      <ProgramScopedProviders><ProjectView /></ProgramScopedProviders>
    </DisplayLengthUnitProvider>
  );
  const view = render(page());
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
  for (const [index, id] of ["B", "A"].entries()) {
    fireEvent.click(screen.getByRole("button", { name: "100" }));
    expect(screen.getByRole("button", { name: "125" })).toBeTruthy();
    const previous = view.container.querySelector("canvas");
    projectId = id;
    view.rerender(page());
    expect(previous?.isConnected).toBe(false);
    expect(screen.getByRole("button", { name: "100" })).toBeTruthy();
    expect(dispose).not.toHaveBeenCalled();
    expect(getViz3DEngine()).toBe(engine);
    expect(engine.getCanvasDocument()).toBe(document);
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(index + 2));
  }
  view.unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(engine.getCanvasDocument()).toBeNull();
});
