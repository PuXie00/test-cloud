import { describe, expect, it } from "vitest";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { createModelArray, modelArrayInputError, type ModelArrayOptions } from "./model-array";
import { buildObjectClipboardSnapshots } from "./scene-object-edit";

const zero = { x: 0, y: 0, z: 0 };
const source = (id: number, patch?: Partial<ControlledObject>): ControlledObject => ({
  id,
  name: `模型 ${id}`,
  controlType: "staticProp",
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: zero,
  rotation: zero,
  centerOffset: zero,
  color: "#aabbcc",
  maxAxisVelocity: 100,
  pulleyDistance: 0,
  modelRunDirection: 1,
  axes: [],
  params: {},
  ...patch,
});

const options: ModelArrayOptions = { copies: 2, translation: zero, rotation: zero, pivot: zero };

describe("模型阵列", () => {
  it("按三轴位移递增，并为每个阵列组生成唯一编号与副本名", () => {
    const original = source(1, {
      position: { x: 300, y: 1000, z: 500 },
      modelId: "shared-model",
      axes: [{ key: "a1", custom: true, mount: { x: 100, z: -50 } }],
    });
    let id = 10;
    const copies = createModelArray(
      [original], [original], { ...options, translation: { x: 100, y: 200, z: -50 } }, () => id++,
    );
    expect(copies.map(({ id, name, position, modelId }) => ({ id, name, position, modelId }))).toEqual([
      { id: 10, name: "模型 1 副本", position: { x: 400, y: 1200, z: 450 }, modelId: "shared-model" },
      { id: 11, name: "模型 1 副本 2", position: { x: 500, y: 1400, z: 400 }, modelId: "shared-model" },
    ]);
    expect(original.position).toEqual({ x: 300, y: 1000, z: 500 });
    expect(copies[0]?.axes).toEqual(original.axes);
    expect(copies[0]?.axes).not.toBe(original.axes);
  });

  it("围绕世界坐标中心转动整组并使副本朝向随组转动", () => {
    const original = source(1, { position: { x: 300, y: 0, z: 0 } });
    let id = 2;
    const copies = createModelArray([original], [original], {
      ...options,
      rotation: { x: 0, y: 90, z: 0 },
      pivot: { x: 100, y: 0, z: 0 },
      translation: { x: 0, y: 25, z: 0 },
    }, () => id++);
    expect(copies.map(({ position }) => position)).toEqual([
      { x: 100, y: 25, z: -200 }, { x: -100, y: 50, z: 0 },
    ]);
    expect(copies.map(({ rotation }) => rotation)).toEqual([
      { x: 0, y: 90, z: 0 }, { x: 0, y: 180, z: 0 },
    ]);
  });

  it("保持复制组内的原挂载姿态，各组子模型挂载到自己的父模型", () => {
    const parent = source(1);
    const child = source(2, { parentId: parent.id, position: { x: 100, y: 200, z: 300 } });
    const originals = [parent, child];
    const snapshots = buildObjectClipboardSnapshots(originals, [parent.id]);
    let id = 10;
    const copies = createModelArray(snapshots, originals, { ...options, translation: { x: 1000, y: 0, z: 0 } }, () => id++);
    expect(copies.map(({ id, parentId }) => [id, parentId])).toEqual([
      [10, undefined], [11, 10], [12, undefined], [13, 12],
    ]);
    expect(copies[1]?.position).toEqual(child.position);
    expect(copies[3]?.position).toEqual(child.position);
  });

  it("拦截超量生成和不符合模型控制类型的旋转", () => {
    expect(modelArrayInputError({ ...options, copies: 101 }, 2, 201)).toBe("副本组数须为 1–100 的整数");
    const restricted = source(1, { controlType: "multiPointSwing" });
    expect(() => createModelArray([restricted], [restricted], {
      ...options, rotation: { x: 15, y: 0, z: 0 },
    }, () => 2)).toThrow("只允许修改局部 Y 轴朝向");
  });
});
