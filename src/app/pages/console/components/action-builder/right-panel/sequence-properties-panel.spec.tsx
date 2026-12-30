// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";

import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";

import type {

  ActionSequenceConfig,

  AxisMotionProfiles,

  MotionProfile,

} from "@/app/project/action-sequence/types";

import { createPoseEditStore, PoseEditStoreContext } from "../pose-edit-store";
import type { SequenceSelection } from "../sequence-selection";
import type { BatchResult } from "../batch-ops";

import {

  SequencePropertiesPanel,

  type SequencePropertiesPanelProps,

} from "./sequence-properties-panel";



const trap = (accelMs: number, decelMs: number): MotionProfile => ({

  kind: "trapezoid",

  params: { accelMs, decelMs },

});



const profiles = (accelMs: number, decelMs: number): AxisMotionProfiles => ({

  v1: trap(accelMs, decelMs),

  v2: trap(accelMs, decelMs),

  v3: trap(accelMs, decelMs),

});



const { builderState } = vi.hoisted(() => ({

  builderState: {

    current: {

      getTimelineObject: (_objectId?: number) => undefined as

        | {

            rangeByAxis?: Partial<

              Record<"v1" | "v2" | "v3", { min: number; max: number }>

            >;

            controlType?: string;

            enabledAxes?: Array<"v1" | "v2" | "v3">;

            maxSpeedByAxis?: Partial<Record<"v1" | "v2" | "v3", number>>;

            minAccelTimeByAxis?: Partial<Record<"v1" | "v2" | "v3", number>>;

            liftSign?: 1 | -1;

          }

        | undefined,

      sequence: null as unknown,
      selectedObjectIds: [] as number[],
      sequences: [] as unknown[],
      cursorMs: 0,
      handleBatchEdit: vi.fn(),
      getTransitionDefaults: vi.fn(),
      handleTransitionDefaultsChange: vi.fn(),
      handleSelectionChange: vi.fn(),
      handleExplodePresets: vi.fn(),
      handleRelayoutPreset: vi.fn(),
      handleRenameMarker: vi.fn(),
      handleSetMarkerTime: vi.fn(),
      handleDeleteMarkers: vi.fn(),
      sequenceIssues: [] as unknown[],

    },

  },

}));



vi.mock("../use-action-builder", () => ({

  useActionBuilder: () => builderState.current,

}));



const sequence: ActionSequenceConfig = {

  id: 1,

  name: "Seq",

  trajectoryMode: false,

  blocks: [

    { id: "pose", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 1, v2: 2, v3: 3 } },

    { id: "later", kind: "pose", objectId: 7, atMs: 2500, pose: { v1: 4, v2: 5, v3: 6 } },

    { id: "enable", kind: "instruction",
      presetId: "set-enabled", objectId: 7, atMs: 500, instr: { enabled: true } },

    {

      id: "static",

      kind: "static-preset",

      presetId: "static-flat",

      atMs: 2000,

      orderedObjectIds: [8, 9],

      params: { v1: 0, v2: 0, v3: 0 },

    },

    {

      id: "dynamic",

      kind: "dynamic-preset",

      presetId: "dynamic-level",

      startMs: 3000,

      endMs: 4000,

      orderedObjectIds: [10, 11],

      params: { startV1: 0, targetV1: 100, v2: 0, v3: 0 },

      profiles: profiles(200, 200),

    },

  ],

  segments: [],

};

const resolved = resolveActionSequence(sequence);

/** 再加一个别的物体的位姿：和 pose 一起选是多选位姿，不是一个运动区间 */
const withOther: ActionSequenceConfig = {
  ...sequence,
  blocks: [
    ...sequence.blocks,
    { id: "other", kind: "pose", objectId: 12, atMs: 2500, pose: { v1: 4, v2: 5, v3: 6 } },
  ],
};



/** 批量修改改出来的动作：右侧面板的数值都从 handleBatchEdit 走 */
const edited: { current: ActionSequenceConfig | null } = { current: null };
const editedPose = (id = "pose") => {
  const block = edited.current?.blocks.find((item) => item.id === id);
  return block?.kind === "pose" ? block.pose : undefined;
};

const handlers = {

  onReplaceBlock: vi.fn(),

  onUpdateSegment: vi.fn(),

  onDeleteBlock: vi.fn(),

};



const renderPanel = (overrides: Partial<SequencePropertiesPanelProps> = {}, unit: "mm" | "m" = "mm") => {

  const nextSequence = overrides.sequence ?? sequence;
  edited.current = null;
  Object.assign(builderState.current, { sequence: nextSequence });
  builderState.current.handleBatchEdit.mockImplementation((edit: (current: ActionSequenceConfig) => BatchResult) => {
    const origin = edited.current ?? nextSequence;
    const result = edit(origin);
    if (result.ok && result.sequence !== origin) edited.current = result.sequence;
    return result;
  });

  const props: SequencePropertiesPanelProps = {

    sequence: nextSequence,

    resolved: nextSequence === sequence ? resolved : resolveActionSequence(nextSequence),

    selection: null,

    ...handlers,

    ...overrides,

  };

  return render(

    <DisplayLengthUnitProvider initialUnit={unit}>

      <PoseEditStoreContext.Provider value={createPoseEditStore()}>

        <SequencePropertiesPanel {...props} />

      </PoseEditStoreContext.Provider>

    </DisplayLengthUnitProvider>,

  );

};



const stepUp = (ariaLabel: string) => {

  const readout = screen.getByLabelText(ariaLabel);

  const numeric = readout.closest("[data-history-interaction='numeric']");

  expect(numeric).not.toBeNull();

  fireEvent.mouseDown(within(numeric as HTMLElement).getByRole("button", { name: "增加" }));

};

const relativeControls = (axisLabel: string) =>
  within(screen.getByRole("group", { name: `${axisLabel} 相对控制` }));

const openRelative = () => fireEvent.click(screen.getByRole("tab", { name: "相对" }));

const applyRelativePreset = (axisLabel: string, preset: string) =>
  fireEvent.click(relativeControls(axisLabel).getByRole("button", { name: preset }));

const expectRelativePresets = (axisLabel: string, presets: string[]) => {
  const row = within(screen.getByRole("group", { name: `${axisLabel} 微调` }));
  expect(row.getAllByRole("button").map((button) => button.textContent)).toEqual(presets);
};


afterEach(() => {

  cleanup();

  builderState.current.getTimelineObject = () => undefined;

  builderState.current.handleBatchEdit.mockReset();
  builderState.current.getTransitionDefaults.mockReset();
  builderState.current.handleTransitionDefaultsChange.mockReset();

  builderState.current.sequenceIssues = [];

  handlers.onReplaceBlock.mockClear();

  handlers.onUpdateSegment.mockClear();

  handlers.onDeleteBlock.mockClear();

});



describe("起始位姿的默认过渡", () => {
  const rates = {
    defaults: { speed: 50, acceleration: 25 },
    limits: { speed: 100, acceleration: 80 },
  };
  const selection = { kind: "block", blockId: "pose" } as const;
  /** 点标题行收起或再展开 */
  const toggle = () => fireEvent.click(screen.getByRole("button", { name: /^默认过渡/ }));

  it("延后开始的首个位姿默认展开，显示搭建值，按显示单位换算，改速度保留加减速度", () => {
    builderState.current.getTransitionDefaults.mockReturnValue(rates);
    renderPanel({ selection }, "m");
    expect(screen.getByText("仅开启虚轴1时启用")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "模型 7 默认过渡参数" })).toBeNull();
    // 收起时只有一行标题和启用条件
    toggle();
    expect(screen.queryByLabelText("默认过渡速度")).toBeNull();
    toggle();
    expect(screen.getByText("未设置")).toBeTruthy();
    expect(screen.getByLabelText("默认过渡速度").textContent).toContain("0.0500m/s");
    expect(screen.getByLabelText("默认过渡加减速度").textContent).toContain("0.0250m/s²");
    expect(builderState.current.handleTransitionDefaultsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "应用搭建默认值" }));
    expect(builderState.current.handleTransitionDefaultsChange).toHaveBeenCalledWith(7, rates.defaults);
    stepUp("默认过渡速度");
    expect(builderState.current.handleTransitionDefaultsChange).toHaveBeenCalledWith(7, { speed: 50.1, acceleration: 25 });
    expect(handlers.onReplaceBlock).not.toHaveBeenCalled();
  });

  it("已经设置且搭建上限降低时收起也标出按上限，展开显示有效值，重置只清本模型的自定义参数", () => {
    builderState.current.getTransitionDefaults.mockReturnValue(rates);
    renderPanel({ selection, sequence: {
      ...sequence, transitionDefaultsByObject: { 7: { speed: 300, acceleration: 90 } },
    } });
    expect(screen.getByRole("button", { name: /^默认过渡/ }).textContent).toContain("已按上限");
    const group = within(screen.getByRole("group", { name: "默认过渡参数" }));
    expect(group.getByText("已按上限")).toBeTruthy();
    expect(screen.getByLabelText("默认过渡速度").textContent).toContain("100.0mm/s");
    expect(screen.getByLabelText("默认过渡加减速度").textContent).toContain("80.0mm/s²");
    stepUp("默认过渡速度");
    expect(builderState.current.handleTransitionDefaultsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "清除自定义过渡参数" }));
    expect(builderState.current.handleTransitionDefaultsChange).toHaveBeenCalledWith(7, undefined);
  });

  it("不是首帧时不显示，默认值缺失时禁止写入", () => {
    builderState.current.getTransitionDefaults.mockReturnValue({ ...rates, defaults: { speed: 0, acceleration: 25 } });
    const view = renderPanel({ selection: { kind: "block", blockId: "later" } });
    expect(screen.queryByLabelText("默认过渡")).toBeNull();
    view.unmount();
    renderPanel({ selection });
    const group = screen.getByRole("group", { name: "默认过渡参数" });
    expect(within(group).getByText("运动参数不完整")).toBeTruthy();
    expect(within(group).queryByRole("button", { name: "增加" })).toBeNull();
    expect(within(group).getByRole("button", { name: "应用搭建默认值" }).hasAttribute("disabled")).toBe(true);
  });

  it("模型不止用虚轴 1 时只显示启用条件，不能展开", () => {
    builderState.current.getTransitionDefaults.mockReturnValue(null);
    renderPanel({ selection });
    expect(screen.getByLabelText("默认过渡").textContent).toContain("仅开启虚轴1时启用");
    expect(screen.queryByRole("button", { name: /^默认过渡/ })).toBeNull();
    expect(screen.queryByLabelText("默认过渡速度")).toBeNull();
  });

  it.each(["static", "dynamic", "ref"])("按模型分别编辑首帧源自 %s 的参数", (blockId) => {
    const selected = blockId === "ref"
      ? { ...sequence, id: 2, blocks: [buildSequenceRefBlock(sequence, { id: "ref", atMs: 500 })] }
      : sequence;
    const [a, b] = blockId === "dynamic" ? [10, 11] : [8, 9];
    builderState.current.getTransitionDefaults.mockImplementation((_, id) => id === a || id === b ? rates : null);
    renderPanel({
      sequence: { ...selected, transitionDefaultsByObject: { [a]: { speed: 60, acceleration: 20 } } },
      selection: { kind: "block", blockId },
    });
    expect(screen.getByRole("button", { name: /^默认过渡/ }).textContent).toContain("自定义");
    // 起点有几个模型时才用名字区分
    expect(within(screen.getByRole("group", { name: `模型 ${a} 默认过渡参数` })).getByText("自定义")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: `模型 ${b} 默认过渡参数` })).getByText("未设置")).toBeTruthy();
    expect(screen.queryByLabelText("模型 7 默认过渡速度")).toBeNull();
    stepUp(`模型 ${a} 默认过渡加减速度`);
    expect(builderState.current.handleTransitionDefaultsChange).toHaveBeenCalledWith(a, { speed: 60, acceleration: 20.1 });
    stepUp(`模型 ${b} 默认过渡加减速度`);
    expect(builderState.current.handleTransitionDefaultsChange).toHaveBeenLastCalledWith(b, { speed: 50, acceleration: 25.1 });
  });
});

describe("SequencePropertiesPanel states", () => {

  it("does not render a sequence-level trajectory switch when nothing is selected", () => {

    renderPanel({ selection: null });

    expect(screen.queryByRole("switch", { name: "强制轨迹" })).toBeNull();

    expect(screen.queryByRole("heading", { name: "动作序列" })).toBeNull();

  });



  it.each([

    [{ kind: "block", blockId: "pose" }, "模型 7"],

    [{ kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" }, /运动区间/],

    [{ kind: "block", blockId: "enable" }, /使能指令/],

    [{ kind: "block", blockId: "static" }, "模型 2 台"],

    [{ kind: "block", blockId: "dynamic" }, "模型 2 台"],

  ] as const)("renders properties for %#", (selection, heading) => {

    renderPanel({ selection: selection as SequenceSelection });

    expect(screen.getByRole("heading", { name: heading })).not.toBeNull();

  });

});



describe("SequencePropertiesPanel edits", () => {

  it("单台和多选用同一套：先开绝对，改一根轴不碰别的", () => {
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["绝对", "相对"]);
    expect(screen.getByRole("tab", { name: "绝对" }).getAttribute("aria-selected")).toBe("true");
    stepUp("虚轴1");
    expect(editedPose()).toEqual({ v1: 2, v2: 2, v3: 3 });
    expect(handlers.onReplaceBlock).not.toHaveBeenCalled();
  });

  it("steps v2/v3 by 0.1 and clamps pose axes to configured range", () => {
    builderState.current.getTimelineObject = () => ({
      rangeByAxis: { v1: { min: 0, max: 1 }, v2: { min: -20, max: 20 }, v3: { min: -20, max: 20 } },
    });
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    stepUp("虚轴1");
    expect(edited.current).toBeNull();
    stepUp("虚轴2");
    expect(editedPose()).toEqual({ v1: 1, v2: 2.1, v3: 3 });
  });

  it("升降的加减往上为正，写上下箭头；停在行程头上", () => {
    builderState.current.getTimelineObject = () => ({ liftSign: -1, rangeByAxis: { v1: { min: 0, max: 1.3 } } });
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    openRelative();
    expectRelativePresets("虚轴1", ["↑ 100", "↑ 50", "↑ 1", "↓ 1", "↓ 50", "↓ 100"]);
    applyRelativePreset("虚轴1", "虚轴1 降低 1");
    expect(editedPose()).toEqual({ v1: 1.3, v2: 2, v3: 3 });
    applyRelativePreset("虚轴1", "虚轴1 升高 1");
    expect(editedPose()).toEqual({ v1: 0.3, v2: 2, v3: 3 });
    expectRelativePresets("虚轴2", ["−5", "−1", "−0.1", "+0.1", "+1", "+5"]);
  });

  it("填的加减回车才算，算完回到 0", () => {
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    openRelative();
    const input = relativeControls("虚轴1").getByRole<HTMLInputElement>("spinbutton");
    fireEvent.change(input, { target: { value: "0.5" } });
    expect(edited.current).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(editedPose()).toEqual({ v1: 1.5, v2: 2, v3: 3 });
    expect(input.valueAsNumber).toBe(0);
  });

  it("单台可以直接填时刻", () => {
    renderPanel({ selection: { kind: "block", blockId: "later" } });
    const input = screen.getByLabelText<HTMLInputElement>("到达时间");
    expect(input.value).toBe("2.5");
    fireEvent.change(input, { target: { value: "2.8" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(edited.current!.blocks.find((block) => block.id === "later")).toMatchObject({ atMs: 2800 });
    expect(screen.queryByRole("button", { name: /秒$/ })).toBeNull();
  });

  it("shows segment duration, ms phase fields, and 加速结束 slider", () => {

    renderPanel({

      selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" },

    });

    expect(screen.getByRole("heading", { name: /运动区间/ })).not.toBeNull();

    expect(screen.getByLabelText("时长").textContent).toContain("1.5");

    // 变速时间直接摆出来，不用展开
    expect(screen.queryByRole("button", { name: "精确设置" })).toBeNull();

    expect(screen.getByRole("spinbutton", { name: "加速时间" })).not.toBeNull();

    expect(screen.getByRole("spinbutton", { name: "匀速时间" }).getAttribute("aria-readonly")).toBe(

      "true",

    );

    expect(screen.getByRole("spinbutton", { name: "减速时间" })).not.toBeNull();

    expect(screen.queryByRole("spinbutton", { name: "加速占比" })).toBeNull();

    expect(screen.getByRole("slider", { name: "加速结束" })).not.toBeNull();

  });



  it("shows 加速结束 slider and 超过上限 when segment peak exceeds axis max", () => {

    builderState.current.getTimelineObject = () => ({

      enabledAxes: ["v1"],

      maxSpeedByAxis: { v1: 1 },

    });

    renderPanel({

      selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" },

    });

    expect(screen.getByRole("heading", { name: /运动区间/ })).not.toBeNull();

    expect(screen.getByRole("slider", { name: "加速结束" })).not.toBeNull();

    expect(screen.getByText(/超过上限/)).not.toBeNull();

  });



  it("shows chart sliders without a velocity-limit for a dynamic preset", () => {

    renderPanel({ selection: { kind: "block", blockId: "dynamic" } });

    expect(screen.getByRole("slider", { name: "加速结束" })).not.toBeNull();

    expect(document.querySelector('[data-testid="velocity-limit"]')).toBeNull();

  });



  it("updates the segment trapezoid profiles with accelMs/decelMs", () => {

    renderPanel({

      selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" },

    });

    // 只有梯形一种，区间里不再给曲线类型
    expect(screen.queryByRole("combobox", { name: "曲线类型" })).toBeNull();

    const accel = screen.getByRole("spinbutton", { name: "加速时间" });

    fireEvent.change(accel, { target: { value: "0.5" } });

    fireEvent.blur(accel);

    expect(handlers.onUpdateSegment).toHaveBeenCalledWith("pose", "later", {

      profiles: expect.objectContaining({

        v1: expect.objectContaining({

          kind: "trapezoid",

          params: expect.objectContaining({ accelMs: 500 }),

        }),

      }),

    });

  });



  it("shows acceleration warnings against max speed / minAccelTime", () => {

    builderState.current.getTimelineObject = () => ({

      enabledAxes: ["v1"],

      minAccelTimeByAxis: { v1: 1 },

      maxSpeedByAxis: { v1: 1 },

    });

    renderPanel({

      selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" },

    });

    expect(screen.getByText(/^加速度 .+ 超过上限 /)).not.toBeNull();

    expect(screen.getByText(/^减速度 .+ 超过上限 /)).not.toBeNull();

  });



  it("shows insufficient-cruise warning when accel plus decel fill duration", () => {

    builderState.current.getTimelineObject = () => ({

      enabledAxes: ["v1"],

      minAccelTimeByAxis: { v1: 1 },

    });

    renderPanel({

      sequence: {

        ...sequence,

        segments: [

          {

            fromRef: "pose",

            toRef: "later",

            settings: { profiles: profiles(800, 800) },

          },

        ],

      },

      selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" },

    });

    expect(screen.getByText("加速与减速时间之和不小于区间时长")).not.toBeNull();

  });



  it("edits command enabled and atMs", () => {

    renderPanel({ selection: { kind: "block", blockId: "enable" } });

    fireEvent.click(screen.getByRole("checkbox", { name: "使能" }));

    expect(handlers.onReplaceBlock).toHaveBeenCalledWith(

      expect.objectContaining({ id: "enable", instr: { enabled: false } }),

    );

    stepUp("时间");

    expect(handlers.onReplaceBlock).toHaveBeenCalledWith(

      expect.objectContaining({ id: "enable", atMs: 600 }),

    );

  });



  it("does not render generic swing fields on preset properties", () => {
    renderPanel({ selection: { kind: "block", blockId: "static" } });

    expect(screen.queryByLabelText("虚轴2")).toBeNull();
    expect(screen.queryByLabelText("虚轴3")).toBeNull();
    expect(screen.queryByText("虚轴2")).toBeNull();
    expect(screen.queryByText("虚轴3")).toBeNull();
    expect(screen.getByLabelText("虚轴1")).not.toBeNull();

    cleanup();
    renderPanel({ selection: { kind: "block", blockId: "dynamic" } });
    expect(screen.queryByLabelText("虚轴2")).toBeNull();
    expect(screen.queryByLabelText("虚轴3")).toBeNull();
    expect(screen.queryByText("虚轴2")).toBeNull();
    expect(screen.queryByText("虚轴3")).toBeNull();
  });

  it("edits static preset registry params without participant reorder or pose table", () => {

    renderPanel({ selection: { kind: "block", blockId: "static" } });

    stepUp("升降");

    expect(handlers.onReplaceBlock).toHaveBeenCalledWith(

      expect.objectContaining({

        id: "static",

        params: expect.objectContaining({ v1: 1 }),

      }),

    );

    expect(screen.queryByRole("button", { name: "下移 8" })).toBeNull();

    expect(screen.queryByRole("button", { name: "上移 8" })).toBeNull();

    expect(screen.queryByLabelText("生成位姿")).toBeNull();

    expect(screen.queryByText("参与物体顺序")).toBeNull();

    expect(screen.getByText(/每物体 1 个位姿/)).not.toBeNull();

  });



  it("shows 待修复内容 when preset params put generated poses outside limits", () => {

    builderState.current.sequenceIssues = [

      {

        severity: "error",

        code: "limit-exceeded",

        message: "axis v1 position 1800 outside [0, 1000]",

        objectId: 8,

        blockId: "static",

      },

    ];

    renderPanel({ selection: { kind: "block", blockId: "static" } });

    expect(screen.getByLabelText("待修复内容")).not.toBeNull();

    expect(screen.getByText("模型 8 虚轴1 位姿 1800 超出范围 [0, 1000]")).not.toBeNull();

  });



  it("shows angle-protection copy on the matching pose", () => {

    builderState.current.sequenceIssues = [

      {

        severity: "error",

        code: "angle-protection",

        message: "当前高度 0 mm 下虚轴2 允许 [0, 0]°，实际 10°",

        objectId: 7,

        blockId: "pose",

      },

    ];

    renderPanel({ selection: { kind: "block", blockId: "pose" } });

    expect(screen.getByLabelText("待修复内容")).not.toBeNull();

    expect(screen.getByText("模型 7 当前高度 0 mm 下虚轴2 允许 [0, 0]°，实际 10°")).not.toBeNull();

  });



  it("shows motor-overspeed copy on the matching motion segment", () => {

    builderState.current.sequenceIssues = [

      {

        severity: "error",

        code: "motor-overspeed",

        message: "在 t = 1.10s 处线速度达到 558.9 mm/s，超过电机限速 500 mm/s。建议将本段时长延长至 9.17s",

        objectId: 7,

        segmentKey: "pose->later",

      },

    ];

    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" } });

    expect(screen.getByLabelText("待修复内容")).not.toBeNull();

    expect(
      screen.getByText(
        "在 t = 1.10s 处线速度达到 558.9 mm/s，超过电机限速 500 mm/s。建议将本段时长延长至 9.17s",
      ),
    ).not.toBeNull();

  });



  it("lists only enabledAxes on a single pose", () => {
    builderState.current.getTimelineObject = () => ({ enabledAxes: ["v1"] });
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    expect(screen.getByLabelText("虚轴1")).not.toBeNull();
    expect(screen.queryByLabelText("虚轴2")).toBeNull();
    expect(screen.queryByLabelText("偏转")).toBeNull();
  });
});

describe("SequencePropertiesPanel multi-pose", () => {

  const pickBoth = (): SequenceSelection => ({ kind: "multi-block", blockIds: ["pose", "other"] });

  it("标题写谁；单台才有的时刻、经过不出现", () => {
    renderPanel({ sequence: withOther, selection: pickBoth() });
    expect(screen.getByRole("heading", { name: "模型 2 台" })).not.toBeNull();
    expect(screen.queryByLabelText("到达时间")).toBeNull();
    expect(screen.queryByRole("button", { name: "虚轴1 经过" })).toBeNull();
  });

  it("edits the poses of a mixed selection and only counts the other kinds", () => {
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "enable"] } });
    expect(screen.getByLabelText("虚轴1")).not.toBeNull();
    expect(screen.getByText("另有 指令 1 个，多选时不能修改")).not.toBeNull();
  });

  it("位姿和预设一起选中时一起改：升降往上为正，预设整体平移；不能设成同一个绝对值", () => {
    builderState.current.getTimelineObject = () => ({ enabledAxes: ["v1"], liftSign: -1 });
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "static"] } });
    expect(screen.queryByRole("tab", { name: "绝对" })).toBeNull();
    applyRelativePreset("虚轴1", "虚轴1 降低 50");
    expect(editedPose()).toMatchObject({ v1: 51 });
    expect(edited.current!.blocks.find((block) => block.id === "static")).toMatchObject({ params: { v1: 50 } });
    expect(edited.current!.blocks.find((block) => block.id === "later")).toMatchObject({ pose: { v1: 4 } });
  });

  it("keeps the count-only panel when nothing selected can be edited together", () => {
    renderPanel({
      sequence: {
        ...sequence,
        blocks: [
          ...sequence.blocks,
          { id: "off", kind: "instruction", presetId: "set-enabled", objectId: 7, atMs: 5000, instr: { enabled: false } },
        ],
      },
      selection: { kind: "multi-block", blockIds: ["enable", "off"] },
    });
    expect(screen.getByRole("heading", { name: "多选" })).not.toBeNull();
    expect(screen.getByText("已选 2 项")).not.toBeNull();
    expect(screen.queryByRole("tab", { name: "绝对" })).toBeNull();
  });

  it("不同动作种类各占一行，只改这一行管的那几台", () => {
    builderState.current.getTimelineObject = (objectId?: number) =>
      objectId === 7
        ? { enabledAxes: ["v1"], liftSign: -1 }
        : { enabledAxes: ["v1"], controlType: "continuousRotation", rotary: { axis: "v1", sign: 1 } };
    const blocks = withOther.blocks.map((block) =>
      block.id === "other" ? { ...block, approach: { v1: { direction: 0 as const } } } : block) as typeof withOther.blocks;
    renderPanel({ sequence: { ...withOther, blocks }, selection: pickBoth() });
    openRelative();
    applyRelativePreset("升降", "升降 升高 1");
    expect([editedPose("pose")!.v1, editedPose("other")!.v1]).toEqual([0, 4]);
    applyRelativePreset("旋转", "旋转 顺时针 1");
    expect([editedPose("pose")!.v1, editedPose("other")!.v1]).toEqual([0, 5]);
  });

  it("shows a mixed absolute value as --", () => {
    renderPanel({ sequence: withOther, selection: pickBoth() });
    expect(screen.getByLabelText("虚轴1").textContent).toContain("--");
  });

  it("applies signed increments to selected poses without setting a pass-through axis", () => {
    renderPanel({
      sequence: {
        ...withOther,
        blocks: [
          { id: "pose", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 1, v2: 2 } },
          { id: "other", kind: "pose", objectId: 12, atMs: 2500, pose: { v2: 5 } },
        ],
        segments: [],
      },
      selection: pickBoth(),
    });
    openRelative();
    applyRelativePreset("虚轴1", "+1");
    expect([editedPose("pose"), editedPose("other")]).toEqual([{ v1: 2, v2: 2 }, { v2: 5 }]);
    applyRelativePreset("虚轴2", "+0.1");
    expect([editedPose("pose"), editedPose("other")]).toEqual([{ v1: 2, v2: 2.1 }, { v2: 5.1 }]);
  });

  it("deletes every selected pose from the multi-pose panel", () => {
    renderPanel({ sequence: withOther, selection: { kind: "multi-block", blockIds: ["pose", "other"] } });
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(handlers.onDeleteBlock).toHaveBeenCalledWith(["pose", "other"]);
  });

  it("deletes a mixed multi-selection", () => {
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "enable"] } });
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(handlers.onDeleteBlock).toHaveBeenCalledWith(["pose", "enable"]);
  });

});



describe("SequencePropertiesPanel explode presets", () => {
  afterEach(() => {
    builderState.current.handleExplodePresets.mockClear();
  });

  it("explodes the selected preset from its properties", () => {
    renderPanel({ selection: { kind: "block", blockId: "static" } });
    fireEvent.click(screen.getByRole("button", { name: "拆解为位姿" }));
    expect(builderState.current.handleExplodePresets).toHaveBeenCalledWith(["static"]);
  });

  it("explodes only the presets of a mixed selection", () => {
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "static", "dynamic"] } });
    fireEvent.click(screen.getByRole("button", { name: "拆解所选预设（2）" }));
    expect(builderState.current.handleExplodePresets).toHaveBeenCalledWith(["static", "dynamic"]);
  });

  it("has no explode button without presets", () => {
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "later"] } });
    expect(screen.queryByRole("button", { name: /拆解/ })).toBeNull();
  });
});

describe("SequencePropertiesPanel markers", () => {
  const withMarkers: ActionSequenceConfig = {
    ...sequence,
    markers: [
      { id: "m1", atMs: 1200, name: "灯光切换" },
      { id: "m2", atMs: 3000, name: "演员入场" },
    ],
  };

  afterEach(() => {
    builderState.current.handleRenameMarker.mockClear();
    builderState.current.handleSetMarkerTime.mockClear();
    builderState.current.handleDeleteMarkers.mockClear();
  });

  it("edits the name and time of one marker", () => {
    renderPanel({ sequence: withMarkers, selection: { kind: "markers", markerIds: ["m1"] } });
    expect(screen.getByRole("heading", { name: "标记" })).not.toBeNull();
    const name = screen.getByRole("textbox", { name: "标记名称" });
    fireEvent.change(name, { target: { value: "切光" } });
    fireEvent.blur(name);
    expect(builderState.current.handleRenameMarker).toHaveBeenCalledWith("m1", "切光");
    stepUp("标记时间");
    expect(builderState.current.handleSetMarkerTime).toHaveBeenCalledWith("m1", 1300);
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(builderState.current.handleDeleteMarkers).toHaveBeenCalledWith(["m1"]);
  });

  it("restores the name instead of saving a blank one", () => {
    renderPanel({ sequence: withMarkers, selection: { kind: "markers", markerIds: ["m1"] } });
    const name = screen.getByRole("textbox", { name: "标记名称" }) as HTMLInputElement;
    fireEvent.change(name, { target: { value: "  " } });
    fireEvent.blur(name);
    expect(builderState.current.handleRenameMarker).not.toHaveBeenCalled();
    expect(name.value).toBe("灯光切换");
  });

  it("lists several markers and deletes them together", () => {
    renderPanel({ sequence: withMarkers, selection: { kind: "markers", markerIds: ["m1", "m2"] } });
    expect(screen.getByRole("heading", { name: "多选标记" })).not.toBeNull();
    expect(screen.getByText("已选 2 个标记")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(builderState.current.handleDeleteMarkers).toHaveBeenCalledWith(["m1", "m2"]);
  });
});

describe("SequencePropertiesPanel preset layout", () => {
  const slope = (layout?: { angleDeg: number; offsets: number[] }): ActionSequenceConfig => ({
    ...sequence,
    blocks: [
      {
        id: "slope",
        kind: "static-preset",
        presetId: "static-slope",
        atMs: 2000,
        orderedObjectIds: [8, 9],
        params: { baseV1: 0, stepV1: 10 },
        ...(layout ? { layout } : {}),
      },
    ],
  });

  afterEach(() => {
    builderState.current.handleRelayoutPreset.mockClear();
  });

  it("shows the direction and re-lays out by angle, auto direction or current positions", () => {
    builderState.current.getTimelineObject = (objectId: number) =>
      ({ name: `吊杆 ${objectId}` }) as never;
    renderPanel({
      sequence: slope({ angleDeg: 30, offsets: [0, 1] }),
      selection: { kind: "block", blockId: "slope" },
    });
    const layout = within(screen.getByRole("region", { name: "排列" }));
    expect(layout.getByText("吊杆 8 → 吊杆 9")).not.toBeNull();
    expect(layout.getByLabelText("排列方向").textContent).toContain("30.0");
    stepUp("排列方向");
    expect(builderState.current.handleRelayoutPreset).toHaveBeenLastCalledWith("slope", 31);
    fireEvent.click(layout.getByRole("button", { name: "自动方向" }));
    expect(builderState.current.handleRelayoutPreset).toHaveBeenLastCalledWith("slope", "auto");
    fireEvent.click(layout.getByRole("button", { name: "按当前坐标重排" }));
    expect(builderState.current.handleRelayoutPreset).toHaveBeenLastCalledWith("slope");
  });

  it("offers to lay out an old preset that still follows the click order", () => {
    renderPanel({ sequence: slope(), selection: { kind: "block", blockId: "slope" } });
    const layout = within(screen.getByRole("region", { name: "排列" }));
    expect(layout.getByText("按选择顺序等距排列（旧预设）")).not.toBeNull();
    fireEvent.click(layout.getByRole("button", { name: "按坐标排列" }));
    expect(builderState.current.handleRelayoutPreset).toHaveBeenCalledWith("slope", "auto");
  });

  it("has no layout section for presets whose shape ignores the order", () => {
    renderPanel({ selection: { kind: "block", blockId: "static" } });
    expect(screen.queryByRole("region", { name: "排列" })).toBeNull();
  });
});

describe("SequencePropertiesPanel back", () => {
  afterEach(() => {
    builderState.current.handleSelectionChange.mockClear();
  });

  it("clears the selected blocks", () => {
    renderPanel({ selection: { kind: "block", blockId: "pose" } });
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(builderState.current.handleSelectionChange).toHaveBeenCalledWith(null);
  });

  it("is there for every kind of properties, including segments and markers", () => {
    renderPanel({ selection: { kind: "multi-block", blockIds: ["pose", "later"], focus: "segments" } });
    expect(screen.getByRole("button", { name: "返回" })).not.toBeNull();
    cleanup();
    renderPanel({
      sequence: { ...sequence, markers: [{ id: "m1", atMs: 0, name: "灯光切换" }] },
      selection: { kind: "markers", markerIds: ["m1"] },
    });
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(builderState.current.handleSelectionChange).toHaveBeenCalledWith(null);
  });
});
