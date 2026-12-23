import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture";
import { InternalTexture, InternalTextureSource } from "@babylonjs/core/Materials/Textures/internalTexture";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateRadianceImageDataArrayBufferViews, GetEnvInfo } from "@babylonjs/core/Misc/environmentTextureTools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PBR_MATERIAL_DEFAULTS } from "../materials/pbr-material";
import { SceneObject } from "../objects/SceneObject";
import { SceneManager } from "./SceneManager";
import { THEME_FALLBACK } from "./ThemeBridge";

describe("主场景环境贴图", () => {
  let engine: NullEngine;
  let manager: SceneManager;
  const load = vi.fn<(url: string) => void>();
  let finish: () => void;
  let fail: () => void;

  beforeEach(() => {
    engine = new NullEngine();
    load.mockClear();
    engine.createCubeTexture = (url, _scene, _files, _noMipmap, onLoad, onError) => {
      load(url);
      finish = () => onLoad?.();
      fail = () => onError?.("load failed");
      return new InternalTexture(engine, InternalTextureSource.Cube, true);
    };
    manager = new SceneManager(engine, THEME_FALLBACK);
    manager.attachEnvironment();
  });

  afterEach(() => {
    if (!manager.scene.isDisposed) manager.dispose();
    engine.dispose();
    vi.restoreAllMocks();
  });

  it("从本地加载一张包含漫反射和完整六面反射数据的环境贴图", () => {
    manager.attachEnvironment();
    expect(load).toHaveBeenCalledOnce();
    const [url] = load.mock.calls[0]!;
    expect(url).toBe(`${import.meta.env.BASE_URL}sanGiuseppeBridge.env`);
    const data = readFileSync("public/sanGiuseppeBridge.env");
    const info = GetEnvInfo(data)!;
    expect(info.irradiance).toBeTruthy();
    const levels = CreateRadianceImageDataArrayBufferViews(data, info);
    expect(levels).toHaveLength(Math.log2(info.width) + 1);
    expect(levels.every(level => level.length === 6 && level.every(face => face.byteLength > 0))).toBe(true);
  });

  it("贴图加载前后创建的预设模型均使用场景 PBR 环境光，保留主题背景", () => {
    const { scene } = manager;
    const create = (id: string) => new SceneObject({
      id, shape: "cube", dimensions: { w: 1, h: 1, d: 1 }, color: "#869398",
      position: { x: 0, y: 0, z: 0 }, centerOffset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
    }, scene, THEME_FALLBACK);
    const first = create("first");
    const background = scene.clearColor.clone();
    const meshCount = scene.meshes.length;
    expect(scene.environmentTexture).toBeNull();
    finish();
    const texture = scene.environmentTexture!;
    expect(texture).toBeInstanceOf(CubeTexture);
    expect(scene.iblIntensity).toBe(0.45);
    expect(scene.clearColor).toEqual(background);
    expect(scene.meshes).toHaveLength(meshCount);
    const second = create("second");
    const dispose = vi.spyOn(texture, "dispose");
    for (const object of [first, second]) {
      const material = object.getBodyMesh().material as PBRMaterial;
      expect(material).toBeInstanceOf(PBRMaterial);
      expect(material.roughness).toBe(PBR_MATERIAL_DEFAULTS.roughness);
      expect(material.metallic).toBe(PBR_MATERIAL_DEFAULTS.metalness);
      expect(material.directIntensity).toBeGreaterThan(1);
      expect(material.environmentIntensity).toBe(1);
      // 保持局部贴图为空，Babylon 自动采用所属场景的环境贴图。
      expect(material.reflectionTexture).toBeNull();
      expect(material.getScene().environmentTexture).toBe(texture);
      object.dispose();
    }
    expect(dispose).not.toHaveBeenCalled();
    manager.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("仅预设本体用侧光替代底部补光，切换形状后仍保留侧光", () => {
    const { scene } = manager;
    manager.attachEnvironment();
    const config = {
      id: "preset", shape: "cube", dimensions: { w: 1, h: 1, d: 1 }, color: "#869398",
      position: { x: 0, y: 0, z: 0 }, centerOffset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
    } as const;
    const object = new SceneObject(config, scene, THEME_FALLBACK);
    const names = (mesh: Mesh) => mesh.lightSources.map(light => light.name);
    const ordinary = names(new Mesh("ordinary", scene));
    expect(ordinary).toContain("viz3d-hemi-bottom");
    expect(ordinary).not.toContain("viz3d-preset-side");
    const expected = ordinary.filter(name => name !== "viz3d-hemi-bottom").concat("viz3d-preset-side");
    expect(names(object.getBodyMesh())).toEqual(expected);
    object.applyConfig({ ...config, shape: "sphere" });
    expect(names(object.getBodyMesh())).toEqual(expected);
    object.dispose();
  });

  it("加载失败后保留原有灯光", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lights = [...manager.scene.lights];
    fail();
    expect(manager.scene.environmentTexture).toBeNull();
    expect(manager.scene.lights).toEqual(lights);
  });

  it("场景已销毁时忽略迟到的加载回调", () => {
    manager.dispose();
    finish();
    expect(manager.scene.environmentTexture).toBeNull();
  });
});
