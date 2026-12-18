// @vitest-environment jsdom
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DomLabelRenderer, type DomLabelEntry } from "./DomLabelRenderer";

describe("DomLabelRenderer", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let camera: ArcRotateCamera;
  let host: HTMLDivElement;
  let renderer: DomLabelRenderer;
  const cell = { left: 0, top: 0, width: 800, height: 600 };

  const label = (text: string): DomLabelEntry => {
    const element = document.createElement("div");
    element.textContent = text;
    return { element, worldPosition: Vector3.Zero(), visible: true };
  };

  beforeEach(() => {
    babylon = new NullEngine({ renderWidth: 800, renderHeight: 600, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
    scene = new Scene(babylon);
    camera = new ArcRotateCamera("c", 1, 1, 10, Vector3.Zero(), scene);
    scene.render();
    host = document.createElement("div");
    document.body.appendChild(host);
    renderer = new DomLabelRenderer();
  });

  afterEach(() => {
    renderer.dispose();
    host.remove();
    scene.dispose();
    babylon.dispose();
  });

  // 打开工程时标签可能在引擎第一帧之前推进来
  it("首帧前加入的标签，首帧后显示在画布上", () => {
    const early = label("1.0 m");
    renderer.add(early);

    renderer.render(camera, cell, host);

    expect(host.contains(early.element)).toBe(true);
    expect(early.element.style.display).toBe("block");
  });

  it("首帧后加入的标签直接进标签层", () => {
    renderer.render(camera, cell, host);
    const late = label("2.0 m");
    renderer.add(late);

    expect(host.contains(late.element)).toBe(true);
  });

  it("移除的标签离开画布", () => {
    const entry = label("3.0 m");
    renderer.add(entry);
    renderer.render(camera, cell, host);
    renderer.remove(entry);

    expect(host.contains(entry.element)).toBe(false);
  });
});
