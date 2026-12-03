// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Viz3DEngine } from "./Viz3DEngine";

function createCapture() {
  const doc = document.implementation.createHTMLDocument();
  const canvas = doc.createElement("canvas");
  canvas.width = 2400;
  canvas.height = 1600;
  Object.defineProperties(canvas, {
    clientWidth: { configurable: true, value: 1200 },
    clientHeight: { configurable: true, value: 800 },
  });
  const output = doc.createElement("canvas");
  vi.spyOn(doc, "createElement").mockReturnValue(output);
  const events: string[] = [];
  const drawImage = vi.fn(() => { events.push("copy"); });
  const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]) }));
  vi.spyOn(output, "getContext").mockReturnValue({ drawImage, getImageData } as unknown as CanvasRenderingContext2D);
  const encode = vi.spyOn(output, "toDataURL").mockReturnValue("data:image/png;base64,cover");
  const engine = Object.create(Viz3DEngine.prototype) as Viz3DEngine;
  Object.assign(engine, {
    mounted: true,
    canvas,
    babylonEngine: {
      beginFrame: () => { events.push("begin"); },
      endFrame: () => { events.push("end"); },
    },
    sceneManager: { scene: {} },
    viewportManager: {
      getActiveCellId: () => "right",
      getCellRect: () => ({ left: 500, top: 80, width: 600, height: 400 }),
    },
    renderFrame: () => { events.push("render"); },
  });
  return { engine, canvas, output, drawImage, getImageData, encode, events };
}

describe("工程封面", () => {
  it("每次保存都提交完整的新帧，再按当前格和像素比例缩放为 PNG", () => {
    const { engine, canvas, output, drawImage, events } = createCapture();
    for (let save = 0; save < 2; save++) {
      expect(engine.captureCoverPngBase64()).toBe("data:image/png;base64,cover");
    }
    expect(events).toEqual(["begin", "render", "end", "copy", "begin", "render", "end", "copy"]);
    expect(drawImage).toHaveBeenCalledWith(canvas, 1000, 160, 1200, 800, 0, 0, 960, 640);
    expect([output.width, output.height]).toEqual([960, 640]);
  });

  it.each(["babylonEngine", "sceneManager", "viewportManager"])("缺少 %s 时保留原封面", (missing) => {
    const { engine, events } = createCapture();
    Object.assign(engine, { [missing]: null });
    expect(engine.captureCoverPngBase64()).toBeNull();
    expect(events).toEqual([]);
  });

  it("视口不可见时，即使画布还留着旧尺寸也跳过截图", () => {
    const { engine, canvas, events } = createCapture();
    Object.defineProperty(canvas, "clientWidth", { value: 0 });
    expect(engine.captureCoverPngBase64()).toBeNull();
    expect(events).toEqual([]);
  });

  it("全透明像素和无法读取的画布均不生成封面", () => {
    const { engine, canvas, getImageData, encode } = createCapture();
    // 小尺寸单视图也必须检查透明度，不能直接返回原画布的 PNG。
    canvas.width = 600;
    canvas.height = 400;
    Object.assign(engine, { viewportManager: {
      getActiveCellId: () => "main",
      getCellRect: () => ({ left: 0, top: 0, width: canvas.clientWidth, height: canvas.clientHeight }),
    } });
    const encodeSource = vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64,empty");
    getImageData.mockReturnValueOnce({ data: new Uint8ClampedArray([255, 255, 255, 0]) });
    expect(engine.captureCoverPngBase64()).toBeNull();
    getImageData.mockImplementationOnce(() => { throw new Error("readPixels failed"); });
    expect(engine.captureCoverPngBase64()).toBeNull();
    expect(encode).not.toHaveBeenCalled();
    expect(encodeSource).not.toHaveBeenCalled();
  });
});
