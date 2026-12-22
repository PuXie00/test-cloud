// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { defaultMotionParamsForControlType } from "@/app/project/configuration-rules";
import { defaultShapeDimensions } from "./config-wizard/config-descriptors";
import type { ControlledObject } from "./config-wizard/config-wizard-types";
import { MultiSelectSummaryPanel } from "./multi-select-summary-panel";
import { ControlledObjectForm } from "./property-forms/controlled-object-form";

const object = (id: number): ControlledObject => ({
  id,
  name: `吊杆-0${id}`,
  controlType: "singlePointMove",
  shapePreset: "cube",
  shapeDimensions: defaultShapeDimensions("cube"),
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 4000, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  motionParams: defaultMotionParamsForControlType("singlePointMove"),
  maxAxisVelocity: 100,
  axes: [],
  params: {},
}) as unknown as ControlledObject;
const objects = [object(1), object(2)];

vi.mock("@/app/pages/console/3d/Viz3DProvider", () => ({ useViz3DContext: () => ({}) }));
vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: null }) }));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({
    objects, motors: [], plcs: [],
    findObject: (id: number) => objects.find((item) => item.id === id),
    getObjectBoundPlcId: () => null,
  }),
}));
vi.mock("./scene-arrange-section", () => ({ SceneArrangeSection: () => null }));
vi.mock("./config-wizard/object-axes-editor", () => ({ ObjectAxesEditor: () => null }));
vi.mock("./property-forms/control-type-selector", () => ({ ControlTypeSelector: () => null }));
vi.mock("./property-forms/object-control-type-field", () => ({ ObjectControlTypeField: () => null }));
vi.mock("./property-forms/motion-range-preview-button", () => ({ MotionRangePreviewButton: () => null }));
vi.mock("./property-forms/object-color-field", () => ({ ObjectColorField: () => null }));
vi.mock("./property-forms/project-model-library-dialog", () => ({ ProjectModelLibraryDialog: () => null }));

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

it.each([
  ["批量", <MultiSelectSummaryPanel objectIds={[1, 2]} />],
  ["单个", <ControlledObjectForm objectId={1} />],
])("%s属性里运动参数排在 3D 模型前面", (_name, view) => {
  render(view);
  const motion = screen.getByText("运动参数");
  const model = screen.getByText("3D 模型");
  expect(motion.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
