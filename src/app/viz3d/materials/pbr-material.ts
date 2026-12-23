import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import { hexToColor3 } from "../babylon/utils";

export const PBR_MATERIAL_DEFAULTS = {
  roughness: 0.5,
  metalness: 0.2,
  directIntensity: 1.55,
  // 环境光强度由场景统一控制，预设模型不再额外衰减。
  envIntensity: 1,
} as const;

/** 预设模型使用场景的环境贴图，贴图加载或切换时由 Babylon 自动更新。 */
export const createPbrStandardMaterial = ({ scene }: { scene: Scene }): PBRMaterial => {
  const material = new PBRMaterial("viz3d-pbr", scene);
  material.roughness = PBR_MATERIAL_DEFAULTS.roughness;
  material.metallic = PBR_MATERIAL_DEFAULTS.metalness;
  material.directIntensity = PBR_MATERIAL_DEFAULTS.directIntensity;
  material.environmentIntensity = PBR_MATERIAL_DEFAULTS.envIntensity;
  return material;
};

type LitStandardMaterialOptions = {
  scene: Scene;
  name?: string;
  color?: Color3;
  alpha?: number;
  backFaceCulling?: boolean;
};

/** Lit material: diffuse + ambient fill so back faces are not pure black without IBL. */
export const applyMaterialBaseColor = (material: StandardMaterial, color: Color3): void => {
  material.diffuseColor = color.clone();
  material.ambientColor = color.clone().scaleInPlace(0.22);
};

/** 影子和导入模型的后备材质沿用普通光照。 */
export const createLitStandardMaterial = (options: LitStandardMaterialOptions): StandardMaterial => {
  const material = new StandardMaterial(options.name ?? "viz3d-standard", options.scene);
  if (options.color) {
    applyMaterialBaseColor(material, options.color);
  }
  material.specularColor = material.specularColor.scale(0.35);
  material.roughness = 0.9;
  if (options.alpha !== undefined) {
    material.alpha = options.alpha;
    material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  }
  if (options.backFaceCulling !== undefined) {
    material.backFaceCulling = options.backFaceCulling;
  }
  return material;
};

/**
 * Unlit solid-color material. Babylon PBR path ignores diffuseColor when lighting
 * is off — emissiveColor (or linkEmissiveWithDiffuse for textures) is required.
 */
export const createUnlitHexMaterial = (
  scene: Scene,
  name: string,
  hex: number,
): StandardMaterial => {
  const material = new StandardMaterial(name, scene);
  material.disableLighting = true;
  material.roughness = 1;
  material.specularColor = Color3.Black();
  setUnlitHexMaterialColor(material, hex);
  return material;
};

export const setUnlitHexMaterialColor = (material: StandardMaterial, hex: number): void => {
  const color = hexToColor3(hex);
  material.emissiveColor = color;
  material.diffuseColor = color.clone();
};

/**
 * 标记用材质（吊点、调试指示）：有光照能看出形体，再带一点自发光，暗面不发黑、颜色仍鲜明。
 * glow 是自发光占本色的比例。
 */
export const createMarkerMaterial = (
  scene: Scene,
  name: string,
  hex: number,
  glow: number,
): StandardMaterial => {
  const material = new StandardMaterial(name, scene);
  material.specularColor = new Color3(0.25, 0.25, 0.25);
  material.specularPower = 48;
  setMarkerMaterialColor(material, hex, glow);
  return material;
};

export const setMarkerMaterialColor = (material: StandardMaterial, hex: number, glow: number): void => {
  const color = hexToColor3(hex);
  material.diffuseColor = color;
  material.emissiveColor = color.scale(glow);
  material.ambientColor = color.scale(0.2);
};

export const configureUnlitTexturedMaterial = (material: StandardMaterial): void => {
  material.disableLighting = true;
  material.roughness = 1;
  material.specularColor = Color3.Black();
  // disableLighting 时最终色 ≈ emissive；须白底才能显示 diffuseTexture
  material.emissiveColor = Color3.White();
  material.diffuseColor = Color3.White();
  material.linkEmissiveWithDiffuse = true;
  if (material.diffuseTexture) {
    material.emissiveTexture = material.diffuseTexture;
  }
};
