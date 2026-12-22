// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import { ProjectProvider } from "@/app/project/project-provider";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ProjectStoreProvider, useProjectStore } from "./use-project-store";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ProjectProvider, null, createElement(ProjectStoreProvider, null, children));

const openProject = async () => {
  const view = renderHook(() => ({ store: useProjectStore(), project: useProject() }), { wrapper });
  await waitFor(() => expect(view.result.current.project.loading).toBe(false));
  await act(async () => {
    await view.result.current.project.openProject(GZ_2025_RECORD.folderName);
  });
  return view.result;
};

describe("向导用到的工程操作", () => {
  beforeEach(() => {
    installMemoryProjectAPI();
    const ok = async () => ({ ok: true as const, data: { success: true as const } });
    window.csocketApi = {
      openProject: ok,
      addModelWithDefaultValues: ok,
      modifyModelType: ok,
      configureModelParamModel: ok,
      deleteModelPlc: ok,
      syncMotorPlc: ok,
      configureAxisParamMotor: ok,
    } as unknown as Window["csocketApi"];
  });

  afterEach(() => {
    uninstallMemoryProjectAPI();
    delete (window as unknown as { csocketApi?: unknown }).csocketApi;
  });

  it("新建物体时带上运动方式，吊点和名称都对应，并写进工程文档", async () => {
    const result = await openProject();
    const before = result.current.store.objects.length;

    let created: ReturnType<typeof result.current.store.addObjectFromShape> = null;
    await act(async () => {
      created = result.current.store.addObjectFromShape(
        "cube",
        { x: 5000 },
        { controlType: "dualTiltFourPointSwing", namePrefix: "多点倾斜" },
      );
    });

    expect(created).toMatchObject({
      name: "多点倾斜-01",
      controlType: "dualTiltFourPointSwing",
      position: { x: 5000, y: 4000, z: 0 },
    });
    expect(result.current.store.objects).toHaveLength(before + 1);
    expect(result.current.store.objects.at(-1)?.axes).toHaveLength(2);
    expect(result.current.project.currentProject?.document?.setup.controlledObjects.at(-1)).toMatchObject(
      { name: "多点倾斜-01" },
    );
  });

  it("不带选项时按形状命名，新建成单点移动，工程里已有的物体不变", async () => {
    const result = await openProject();
    const before = result.current.store.objects;
    await act(async () => {
      result.current.store.addObjectFromShape("cube");
    });
    const created = result.current.store.objects.at(-1)!;
    expect(created.name).toMatch(/^立方体-\d+$/);
    expect(created.controlType).toBe("singlePointMove");
    expect(created.axes).toHaveLength(1);
    expect(result.current.store.objects.slice(0, -1)).toEqual(before);
  });

  it("自动绑定把空闲电机绑到吊点，并且一次撤销全部还原", async () => {
    const result = await openProject();

    await act(async () => {
      result.current.store.addObjectFromShape("cube", {}, { controlType: "dualTiltFourPointSwing" });
    });
    const object = result.current.store.objects.at(-1)!;
    const plcId = result.current.store.plcs[0]!.id;
    await act(async () => {
      result.current.store.addMotor({ productModel: result.current.store.motors[0]!.productModel, plcId, busNo: 1 }, 4);
    });
    const bindingsOf = () =>
      result.current.store.motors.filter((motor) => motor.controlledObjectId === object.id);
    expect(bindingsOf()).toHaveLength(0);

    let plan: ReturnType<typeof result.current.store.autoBindAxes> | null = null;
    await act(async () => {
      plan = result.current.store.autoBindAxes();
    });

    expect(plan!.assignments.filter((item) => item.objectId === object.id)).toHaveLength(2);
    expect(bindingsOf().map((motor) => motor.axisKey).sort()).toEqual(["0", "1"]);
    expect(new Set(bindingsOf().map((motor) => `${motor.plcId}:${motor.busNo}`)).size).toBe(1);

    expect(result.current.project.undoLabel).toBe("自动绑定");
    const allBound = result.current.store.motors.filter((motor) => motor.controlledObjectId != null).length;
    await act(async () => {
      result.current.project.undoProjectConfiguration();
    });
    expect(bindingsOf()).toHaveLength(0);
    expect(result.current.store.motors.filter((motor) => motor.controlledObjectId != null).length).toBe(
      allBound - plan!.assignments.length,
    );
  });

  it("切换模型时保留吊点绑定，批量切到轨道车时清零，撤销可恢复", async () => {
    const result = await openProject();
    const { plcId, productModel } = result.current.store.motors[0]!;
    let motorId: number;
    await act(async () => {
      result.current.store.addObjectFromShape("cube", {}, { controlType: "multiPointSwing" });
      motorId = result.current.store.addMotor({ plcId, productModel, busNo: 1 })[0]!.id;
    });
    const object = result.current.store.objects.at(-1)!;
    const axisKey = object.axes[3]!.key;
    const motor = () => result.current.store.motors.find((item) => item.id === motorId)!;
    await act(async () => {
      expect(result.current.store.bindAxis(object.id, axisKey, motorId)).toBe(true);
    });
    const syncMotors = vi.spyOn(window.csocketApi, "syncMotorPlc");
    const changeModel = vi.spyOn(window.csocketApi, "modifyModelType");
    await act(async () => {
      expect(result.current.store.changeObjectControlType([object.id], "continuousRotation").ok).toBe(true);
    });
    expect(result.current.store.findObject(object.id)?.axes).toEqual(object.axes);
    expect(motor()).toMatchObject({ controlledObjectId: object.id, axisKey, axisType: 1 });
    expect(syncMotors).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ deviceId: motorId!, deviceType: 1 }),
    ]));
    expect(changeModel).toHaveBeenCalledWith([
      expect.objectContaining({
        deviceId: object.id,
        paramCount: expect.objectContaining({ axisIdList: [0, 0, 0, motorId!] }),
      }),
    ]);

    await act(async () => {
      result.current.store.updateObjectsBatch([{ id: object.id, patch: { controlType: "railCar" } }]);
    });
    expect(result.current.store.findObject(object.id)?.axes).toEqual([]);
    expect(motor()).toMatchObject({ controlledObjectId: null, axisKey: null });
    await act(async () => {
      expect(result.current.store.bindAxis(object.id, axisKey, motorId)).toBe(false);
      result.current.project.undoProjectConfiguration();
    });
    expect(result.current.store.findObject(object.id)?.axes).toEqual(object.axes);
    expect(motor()).toMatchObject({ controlledObjectId: object.id, axisKey });
  });

  it("没有可分配的电机时不产生撤销记录", async () => {
    const result = await openProject();
    await act(async () => {
      result.current.store.removeMotors(result.current.store.motors.map((motor) => motor.id));
    });
    const undoLabelBefore = result.current.project.undoLabel;

    let plan: ReturnType<typeof result.current.store.autoBindAxes> | null = null;
    await act(async () => {
      plan = result.current.store.autoBindAxes();
    });

    expect(plan!.assignments).toEqual([]);
    expect(result.current.project.undoLabel).toBe(undoLabelBefore);
    expect(undoLabelBefore).not.toBe("自动绑定");
  });
});
