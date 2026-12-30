import { describe, expect, it } from "vitest";
import { Engine } from "@babylonjs/core/Engines/engine";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Scene } from "@babylonjs/core/scene";
import "../engine/Viz3DEngine";

describe("Babylon side effects", () => {
  it("registers the prototype extensions the engine relies on", () => {
    expect(typeof Engine.prototype.createDynamicTexture).toBe("function");
    expect(typeof Engine.prototype.updateDynamicTexture).toBe("function");
    expect(typeof Scene.prototype.pick).toBe("function");
    expect(typeof Scene.prototype.pickWithRay).toBe("function");
  });

  it("俯视图转 PNG 用的 GLSL 顶点着色器一开始就在，不靠主引擎是 WebGL 时顺带加载", () => {
    expect(ShaderStore.ShadersStore.postprocessVertexShader).toContain("gl_Position");
  });
});
