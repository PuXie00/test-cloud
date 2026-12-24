import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../types";
import { Viz3DEngine } from "./Viz3DEngine";

const at = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });

describe("电机牌子的锚点", () => {
  let nullEngine: NullEngine;
  let scene: Scene;

  beforeEach(() => {
    nullEngine = new NullEngine({ renderWidth: 800, renderHeight: 400, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    scene = new Scene(nullEngine);
  });
  afterEach(() => {
    scene.dispose();
    nullEngine.dispose();
  });

  const tagCells = (ends: Record<string, { hoist: Vec3; end: Vec3 }>, split = false) => {
    // 正对着 XY 平面看原点，画面上方是 +Y
    const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2, 10, Vector3.Zero(), scene);
    const rects = split
      ? [{ left: 0, top: 0, width: 400, height: 400 }, { left: 400, top: 0, width: 400, height: 400 }]
      : [{ left: 0, top: 0, width: 800, height: 400 }];
    const engine = new Viz3DEngine();
    Object.assign(engine, {
      canvas: { clientWidth: 800, clientHeight: 400 },
      viewportManager: {
        getCellRects: () => rects.map((rect, index) => ({ id: String(index), rect })),
        getCell: () => ({ camera }),
      },
      objectRegistry: {
        list: () => [{
          id: "7",
          getConfig: () => ({
            hoistAxes: [
              ...Object.keys(ends).map((motorId, index) => ({ index, key: motorId, motorId, motorDisplayIndex: index + 4 })),
              { index: 9, key: "empty", motorId: null, motorDisplayIndex: null },
            ],
          }),
          getHoistTravelEnds: (motorId: string) => ends[motorId],
        }],
      },
    });
    camera.getProjectionMatrix(true);
    return engine.getMotorTagCells();
  };

  it("给出吊点和线头在画布上的位置，线头往下走时在吊点下面；没绑电机的不给", () => {
    const [cell] = tagCells({ "11": { hoist: at(0, 0), end: at(0, -1) } });
    expect(cell!.rect).toEqual({ left: 0, top: 0, width: 800, height: 400 });
    expect(cell!.anchors).toHaveLength(1);
    const [anchor] = cell!.anchors;
    expect(anchor).toMatchObject({ motorId: "11", objectId: "7", axisIndex: 0, label: "1" });
    expect(anchor!.hoist.x).toBeCloseTo(400);
    expect(anchor!.hoist.y).toBeCloseTo(200);
    expect(anchor!.end.y).toBeGreaterThan(200);
  });

  it("线头出了画面仍给，吊点和线头都在画面外才不给；相机后面的那一头用另一头代替", () => {
    const [cell] = tagCells({
      "11": { hoist: at(0, 0), end: at(0, -50) },
      "12": { hoist: at(0, 60), end: at(0, 50) },
      "13": { hoist: at(0, 0), end: at(0, 0, -30) },
    });
    expect(cell!.anchors.map(({ motorId }) => motorId)).toEqual(["11", "13"]);
    expect(cell!.anchors[0]!.end.y).toBeGreaterThan(400);
    expect(cell!.anchors[1]!.end).toEqual(cell!.anchors[1]!.hoist);
  });

  it("分屏时每一格各算各的", () => {
    const cells = tagCells({ "11": { hoist: at(0, 0), end: at(0, 0) } }, true);
    expect(cells.map(({ anchors }) => Math.round(anchors[0]!.hoist.x))).toEqual([200, 600]);
  });
});
