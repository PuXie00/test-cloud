// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "@/app/project/install-memory-project-api";
import { ProjectProvider } from "@/app/project/project-provider";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { BuildDebugProvider } from "../components/build-debug/build-debug-provider";
import { useCoupledSetupLock } from "./coupled-setup-lock";
import { ProjectStoreProvider, useProjectStore } from "./use-project-store";

let snapshots: { descriptor: { id: number }; modelStatus: number; live: boolean }[] = [];
vi.mock("./use-controlled-objects", () => ({
  useControlledObjects: () => ({ snapshots, motorSnapshots: [], getById: vi.fn() }),
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <ProjectProvider>
    <ProjectStoreProvider>
      <BuildDebugProvider>{children}</BuildDebugProvider>
    </ProjectStoreProvider>
  </ProjectProvider>
);

const send = vi.fn();
beforeEach(() => {
  snapshots = [];
  installMemoryProjectAPI();
  send.mockReset().mockResolvedValue({ success: true });
  window.csocketApi = {
    openProject: async () => ({ success: true }),
    syncMotorPlc: send, configureAxisParamMotor: send, configureModelParamModel: send,
    deleteModelPlc: send, deleteDevicePlc: send, modifyModelType: send,
  } as unknown as Window["csocketApi"];
});
afterEach(() => {
  cleanup();
  uninstallMemoryProjectAPI();
  Reflect.deleteProperty(window, "csocketApi");
});

const open = async () => {
  const { result, rerender } = renderHook(() => ({
    project: useProject(), store: useProjectStore(), lock: useCoupledSetupLock(),
  }), { wrapper });
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
  const report = (modelStatus: number, live = true) => {
    snapshots = [{ descriptor: { id: 7 }, modelStatus, live }];
    rerender();
  };
  return { result, report };
};

describe("搭建耦合保护", () => {
  it("跟随实时耦合状态锁住物体和下属电机，拒绝混选、解绑和级联删除，不向设备发送修改", async () => {
    const { result, report } = await open();
    report(16, false);
    expect(result.current.lock.reasonFor([7])).toBeNull();
    report(16);
    expect(result.current.lock.reasonFor([8, 7])).toContain("耦合");
    expect(result.current.lock.reasonFor([], [3, 2])).toContain("耦合");
    expect(result.current.lock.reasonFor([8], [3])).toBeNull();
    const before = result.current.project.getCurrentDocument();
    const { store } = result.current;
    const params = { ...store.findMotor(2)!.params, workingStroke: 125 };
    act(() => {
      store.updateObject(7, { pulleyDistance: 700 });
      store.updateObjectsBatch([{ id: 8, patch: { name: "不应生效" } }, { id: 7, patch: { name: "已锁" } }]);
      expect(store.updateMotor(2, { params })).toBe(false);
      expect(store.bindAxis(7, "0", null)).toBe(false);
      expect(store.removeObjects([7]).ok).toBe(false);
      store.removeMotors([2, 3]);
      store.removePlc(14);
    });
    expect(result.current.project.getCurrentDocument()).toBe(before);
    expect(send).not.toHaveBeenCalled();
    act(() => {
      result.current.store.updateObject(8, { name: "其他物体" });
      expect(result.current.store.updateMotor(3, { params: { ...store.findMotor(3)!.params, workingStroke: 150 } })).toBe(true);
    });
    expect(result.current.store.findObject(8)?.name).toBe("其他物体");
    expect(result.current.store.findMotor(3)?.params.workingStroke).toBe(150);
    expect(result.current.store.findMotor(2)?.params.workingStroke).not.toBe(125);
    report(1);
    expect(result.current.lock.reasonFor([7], [2])).toBeNull();
    act(() => {
      expect(result.current.store.updateMotor(2, { params })).toBe(true);
      result.current.store.updateObject(7, { name: "解耦后" });
    });
    expect(result.current.store.findMotor(2)?.params.workingStroke).toBe(125);
    expect(result.current.store.findObject(7)?.name).toBe("解耦后");
  });

  it("编辑电机参数过程中耦合，恢复原值且不会因回滚补发参数", async () => {
    const { result, report } = await open();
    const params = result.current.store.findMotor(2)!.params;
    act(() => { result.current.project.beginTrackedEdit("motor", "修改电机"); });
    act(() => { result.current.store.updateMotor(2, { params: { ...params, workingStroke: 125 } }); });
    expect(result.current.store.findMotor(2)?.params.workingStroke).toBe(125);
    report(16);
    expect(result.current.store.findMotor(2)?.params).toEqual(params);
    expect(result.current.project.isTrackedEditActive).toBe(false);
    expect(result.current.project.canUndo).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});
