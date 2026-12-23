import { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture";
import type { Scene } from "@babylonjs/core/scene";
import type { Disposable } from "../types";

const ENVIRONMENT_URL = `${import.meta.env.BASE_URL}sanGiuseppeBridge.env`;
const SCENE_IBL_INTENSITY = 0.45;

/** 加载本地环境光，保留主题背景。贴图就绪前或加载失败时继续使用场景灯光。 */
export const createSceneEnvironment = (scene: Scene): Disposable => {
  let disposed = false;
  const texture = new CubeTexture(ENVIRONMENT_URL, scene, {
    onLoad: () => {
      if (disposed || scene.isDisposed) return;
      scene.iblIntensity = SCENE_IBL_INTENSITY;
      scene.environmentTexture = texture;
    },
    onError: (message, error) => {
      if (!disposed) console.warn("[Viz3D] 环境贴图加载失败", message, error);
    },
  });

  return {
    dispose() {
      disposed = true;
      if (scene.environmentTexture === texture) scene.environmentTexture = null;
      texture.dispose();
    },
  };
};
