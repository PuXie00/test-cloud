# 动作序列整体校验实施计划

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**　从时间轴打开整体校验，按所选模型的轨道顺序，直接查看每项极值、发生秒数、对应限值，并能精确回到该模型该时刻。

**结构**　从草稿的解析结果计算各轴极值和发生区间。报告组件按查看范围展示同一批结果；编辑器负责把点击的结果定位到模型、来源块及父序列时间。

**技术栈**　沿用 TypeScript、React、现有 Dialog、Vitest 和 Testing Library。

**设计依据**　[动作序列整体校验](../specs/2026-11-30-sequence-motion-overview-design.md)

## 共同约定

- 模型顺序取时间轴轨道顺序；选择快照取打开报告时的模型。没有选模型时显示全部，已有选择但交集为空时显示空状态。
- 标题和表头以设计稿最新示例为准：「整体校验」「指标」「最大值」「发生时间（s）」「对应限值」。最小位置行显示它自己的下界。时间格直接显示 `6.7`、`6.725`。
- 统计 100% 编程速度下的一轮完整草稿，包含预设及引用的已保存内容。显示单位沿用编辑器会话。读取报告、切换范围与定位均保留模型多选。
- 按项目约定，只运行本计划直接涉及的测试。

## 重点复核

1. 连续经过的轴可能在段首或段尾速度最大，反向运动也参与峰值比较。
2. 匀速或静止会产生连续极值；折返可在不相连的多个时刻取得同一个值。
3. 单个位姿、未控制轴、缺少限值与无法解析的曲线应有各自的显示状态。
4. 非本序列模型被选中时，总览不应自动扩大范围；跨类型模型需按运动含义分组。
5. 引用中的非网格时刻和滚出视野的模型必须能重复精确定位，保留已有多选。

### 一、计算各轴的极值与发生区间

文件：新增 `src/app/project/action-sequence/sequence-motion-extrema.ts` 及同目录 `sequence-motion-extrema.spec.ts`。

接口：`collectAxisExtrema(resolved: ResolvedActionSequence, objectId: number, axis: VirtualAxisId): AxisExtrema`。按最小位置、最大位置、最大速度、最大加速度、最大减速度键返回数值、完整性状态和有序发生区间。区间包含原始 `startMs`、`endMs` 和首达处对应的块或运动段标识。缺失的数值用空值表示。

- [ ] 先写失败测试。以 0→100 mm、1200 ms、首尾各加减速 200 ms 的梯形为例，断言峰值 100 mm/s、发生区间 [200, 1000] ms，加减速度为 500 mm/s²、各自从 0 和 1000 ms 起。反向用例得相同速率。再覆盖经过速度大于匀速、并列区间、单姿态、静止、坏曲线及跨引用的父时间。
- [ ] 运行 `pnpm exec vitest run sequence-motion-extrema.spec.ts`，确认失败发生在缺失的统计逻辑。
- [ ] 使用 `objectAxisMotions` 对连续轴运动去重，复用 `axisMotionShape`、`calculateMotionProfileKinematics`、`boundaryTrapezoidKinematics` 和解析结果中的引用来源。比较完整精度的端点、变速起止点和平台，保留相邻区间或独立发生处。补齐首末已知姿态的保持时间。单个位姿可报告位置，运动学行显示「无运动区间」。
- [ ] 重跑该测试，确认计算和来源断言通过，提交本步。

### 二、按模型、运动和范围生成报告

文件：在 `src/app/pages/console/components/action-builder/editor-dock/` 新增 `sequence-motion-report.ts`、`sequence-motion-report.spec.ts`。

接口：`buildSequenceMotionReport(sequence: ActionSequenceConfig, resolved: ResolvedActionSequence, objects: readonly ControlledObject[], selectedIds: readonly number[] | null): SequenceMotionReport`。`null` 表示全部，数组表示所选范围。返回轨道有序的模型组、运动轴、五项指标和各运动的最快模型摘要。每个可定位的结果带模型 ID、原始发生区间及其来源。

- [ ] 写失败测试：轨道 A、B、C 选 C、A 得 A、C；仅选未参与模型时为空；缺少限值时保留有效峰值；毫米与角度分别汇总；并列峰值依次按时刻和轨道顺序取摘要；不完整的同类运动使相应摘要显示「未完整校验」。
- [ ] 运行 `pnpm exec vitest run sequence-motion-report.spec.ts`，检查上述断言失败。
- [ ] 复用 `curveRowObjectIds`、模型运动类型对应的轴定义和 `ControlledObject` 的行程、最大速度、最短加减速时间，按完整精度比较后交给界面换算单位。沿用序列校验的限值和容差。只有指令的模型显示「无运动数据」，只对当前范围汇总。
- [ ] 重跑本步测试并提交。

### 三、接入编辑器、展示报告并精确定位

文件：在上述 `editor-dock/` 新增 `sequence-motion-report-dialog.tsx`、`sequence-motion-report-dialog.spec.tsx`；修改该目录的 `editor-dock.tsx`、`editor-dock.spec.tsx`，以及相邻 `timeline/` 下的 `timeline-toolbar.tsx`、`timeline-editor.tsx` 和轨道/曲线视图实际渲染模型标签的位置。

接口：`onLocate({ objectId, atMs, sourceId, metricLabel })` 将每个可点击的时间交回编辑器。为时间轴新增带递增请求号的只读定位目标，允许连续定位同一模型。报告渲染使用同一份状态生成总览与详情。

- [ ] 写失败用例：从时间轴打开「整体校验」；同时可见每项的「最大值」与「发生时间（s）」，6700 ms 显示为 `6.7`，6725 ms 显示为 `6.725`。点击后核对回调的 6725、模型 ID 和来源，模型多选维持原值。再覆盖切换整个序列、解析错误、重复峰值、单位切换与只读模式。
- [ ] 运行 `pnpm exec vitest run sequence-motion-report-dialog.spec.tsx editor-dock.spec.tsx`，确认入口或定位断言失败。
- [ ] 工具栏按钮打开报告并记录选择。用现有 Dialog 显示可滚动的模型组和粘性表头，默认露出指标与时间，可收起模型组；多模型顶部显示同类运动的峰值、时间和模型。静止、不可算及超限均显示文字状态。保留解析失败原因供面板显示。
- [ ] 点时间后关闭面板、暂停编辑器预览，按原始毫秒移动游标并显示指标和秒数；显式滚入目标行和时刻，必要时展示对应轨道或引用块。兼顾曲线和轨道视图，以及所选范围外的全序列结果。再次打开时根据当前草稿重算。
- [ ] 跑上述两组界面测试和 `pnpm exec vitest run sequence-motion-extrema.spec.ts sequence-motion-report.spec.ts`；手动用多选、只读、引用和非网格时间走一遍打开与定位，确认来源和表格一致后提交。
