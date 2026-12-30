// 按路径引入 Babylon 时，原型扩展不会自动注册（以前靠 `import * as core` 全量带入）。
// 这里集中引入用到的副作用模块；新用到 scene / engine 上的扩展方法时在此补充。

// scene.pick / pickWithRay：点选物体、Gizmo 工具层
import "@babylonjs/core/Culling/ray";
// engine.createDynamicTexture：WebGL 下的 DynamicTexture（吊点标签）；WebGPU 引擎自带
import "@babylonjs/core/Engines/Extensions/engine.dynamicTexture";
// 吊点配置的模型俯视图：Babylon 用一个单独的 WebGL 引擎把像素转成 PNG，要用 GLSL 的全屏顶点着色器。
// 主引擎是 WebGPU 时只会加载 WGSL 那份，缺了就报 Cannot read properties of null (reading 'program')
import "@babylonjs/core/Shaders/postprocess.vertex";
