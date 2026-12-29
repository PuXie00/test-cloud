import { describe, expect, it } from "vitest";
import { planAiTemplateMutation, queryAiTemplates } from "../src/app/ai-bridge/ai-action-templates";
import { MOTION_DEFAULTS } from "../src/app/project/configuration-rules";
import { buildSequenceRefBlock } from "../src/app/project/action-sequence/sequence-ref";
import type { ActionSequenceConfig } from "../src/app/project/action-sequence/types";
import { createEmptyDocument } from "../src/app/project/project-document-empty";
import type {
  ControlledObjectConfig,
  ProjectDocument,
} from "../src/app/project/project-document-types";

const OBJECT_A = 1;

const makeObject = (id: number, name: string): ControlledObjectConfig => ({
  id,
  name,
  controlType: 2,
  enabledVirtualAxes: ["v1"],
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  pulleyDistance: 0,
  modelRunDirection: 1,
  driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
  maxAxisVelocity: 200,
  motionParams: { h: { ...MOTION_DEFAULTS.move } },
  params: {},
});

const existing: ActionSequenceConfig = {
  id: 5,
  name: "开场",
  trajectoryMode: false,
  blocks: [],
  segments: [],
};

const documentOf = (): ProjectDocument => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [makeObject(OBJECT_A, "A")];
  document.motion.actionSequences = [existing];
  return document;
};

const rise = (id: number, name: string, toV1 = 100): ActionSequenceConfig => ({
  id,
  name,
  trajectoryMode: false,
  blocks: [
    { id: "p0", kind: "pose", objectId: OBJECT_A, atMs: 0, pose: { v1: 0 } },
    { id: "p1", kind: "pose", objectId: OBJECT_A, atMs: 4000, pose: { v1: toV1 } },
  ],
  segments: [],
});

const create = (document: ProjectDocument, ...templates: unknown[]) =>
  planAiTemplateMutation(document, { kind: "create-templates", templates });
const update = (document: ProjectDocument, ...templates: unknown[]) =>
  planAiTemplateMutation(document, { kind: "update-templates", templates });
const remove = (document: ProjectDocument, ...ids: number[]) =>
  planAiTemplateMutation(document, { kind: "delete-templates", ids });

const withoutId = ({ id: _id, ...template }: ActionSequenceConfig) => template;

const paired = () => {
  const document = documentOf();
  document.motion.actionSequences.push({ ...existing, id: 6, name: "收尾" });
  return document;
};

describe("批量动作模板", () => {
  it("查询按请求顺序保留重复项，任何一项缺失都不返回部分数据", () => {
    const document = paired();
    const [a, b] = document.motion.actionSequences;
    expect(queryAiTemplates(document, [6, 5, 6])).toEqual({ ok: true, kind: "query-templates", templates: [b, a, b] });
    expect(queryAiTemplates(document, [5, 9])).toMatchObject({ ok: false, code: "TEMPLATE_NOT_FOUND" });
  });

  it("创建时由控台按顺序分配 ID，错峰单帧与多帧可原样回读", () => {
    const document = documentOf();
    document.setup.controlledObjects.push(makeObject(2, "B"));
    const shape: ActionSequenceConfig = {
      ...existing, name: "错峰", trajectoryMode: true, transitionDefaultsByObject: { 2: { speed: 20, acceleration: 10 } },
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 100 } },
        { id: "b", kind: "pose", objectId: 2, atMs: 100_000, pose: { v1: 200 } },
      ],
    };
    const multi = rise(9, "上升");
    const plan = create(document, withoutId(shape), withoutId(multi));
    expect(plan.result).toEqual({ ok: true, kind: "create-templates", ids: [6, 7] });
    expect(plan.document!.setup).toBe(document.setup);
    expect(plan.document!.motion.programs).toBe(document.motion.programs);
    expect(queryAiTemplates(plan.document!, [7, 6])).toEqual({
      ok: true, kind: "query-templates", templates: [{ ...multi, id: 7 }, { ...shape, id: 6 }],
    });
    expect(document.motion.actionSequences).toEqual([existing]);
    const again = update(plan.document!, { ...multi, id: 7, note: "更新" }, { ...shape, id: 6, name: "错峰2" });
    expect(again.document!.motion.actionSequences[1]).toEqual({ ...shape, id: 6, name: "错峰2" });
    expect(again.document!.motion.actionSequences[2]).toEqual({ ...multi, id: 7, note: "更新" });
  });

  it("只覆盖指定项，保持原位置并按最终名称检查重名", () => {
    const document = paired();
    const untouched = rise(8, "尾声");
    document.motion.actionSequences.push(untouched);
    const plan = update(document, rise(6, " 开场 "), rise(5, "收尾"));
    expect(plan.result).toEqual({ ok: true, kind: "update-templates" });
    expect(plan.document!.motion.actionSequences).toEqual([rise(5, "收尾"), rise(6, "开场"), untouched]);
    expect(plan.document!.motion.actionSequences[2]).toBe(untouched);
    expect(update(document, rise(5, "收尾")).result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(update(document, rise(6, "同名"), rise(5, " 同名 ")).document).toBeUndefined();
    expect(update(document, rise(5, "1".repeat(16))).result.ok).toBe(false);
  });

  it("同内容键序不同不写入", () => {
    const reordered = { segments: [], blocks: [], trajectoryMode: false, name: "开场", id: 5 };
    const doc = documentOf();
    doc.motion.actionSequences = [{ ...existing, note: undefined }];
    const plan = update(doc, reordered);
    expect(plan.result.ok).toBe(true);
    expect(plan.document).toBeUndefined();
  });

  it("拒绝空批次、错误结构、旧 tracks、重复或不存在的编号，创建与更新不能混用", () => {
    const doc = documentOf();
    for (const plan of [
      create(doc), update(doc), remove(doc), create(doc, existing), update(doc, withoutId(existing)),
      update(doc, { id: 5, name: "x", blocks: [] }), update(doc, { ...existing, tracks: [] }),
      update(doc, existing, existing), update(doc, rise(0, "x")), remove(doc, 5, 5), remove(doc, 5, 65536),
    ]) {
      expect(plan.result).toMatchObject({ ok: false, code: "INVALID_SEQUENCE" });
      expect(plan.document).toBeUndefined();
    }
    for (const plan of [update(doc, rise(5, "x"), rise(9, "y")), remove(doc, 5, 9)]) {
      expect(plan.result).toMatchObject({ ok: false, code: "TEMPLATE_NOT_FOUND" });
      expect(plan.document).toBeUndefined();
    }
    expect(doc.motion.actionSequences).toEqual([existing]);
  });

  it("最后一项无效时，创建和更新均不提交前面的合法项", () => {
    const doc = paired();
    const original = structuredClone(doc);
    const dup = rise(6, "重复块");
    dup.blocks[1] = { ...dup.blocks[1], id: "p0" };
    const ghost = rise(6, "未知物体");
    ghost.blocks = ghost.blocks.map(block => ({ ...block, objectId: 99 }));
    for (const bad of [dup, ghost, rise(6, "超限", 5000), { ...rise(6, "循环"), loop: true }]) {
      for (const plan of [
        update(doc, rise(5, "新名"), bad),
        create(doc, withoutId(rise(5, "新名")), withoutId(bad)),
      ]) {
        expect(plan.result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
        expect(plan.document).toBeUndefined();
      }
    }
    expect(update(doc, rise(5, "超限", 5000)).result).toMatchObject({
      ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: "limit-exceeded" })]),
    });
    expect(doc).toEqual(original);
  });

  it("批量删除保留其它序列内的引用快照，任一仍编排在节目中时禁止整批删除", () => {
    const doc = paired();
    const parent = { ...existing, id: 7, name: "父", blocks: [buildSequenceRefBlock(existing, { id: "r", atMs: 0 })] };
    doc.motion.actionSequences.push(parent);
    const plan = remove(doc, 6, 5);
    expect(plan.document?.motion.actionSequences).toEqual([parent]);
    expect(plan.document?.motion.actionSequences[0]).toBe(parent);
    doc.motion.programs.push({ id: "p", name: "节目", chapters: [
      { id: "c", name: "第二幕", items: [{ entryId: "a1", channelIndex: 1, kind: "sequence", refId: 6 }] },
    ] });
    const before = structuredClone(doc);
    const blocked = remove(doc, 5, 6);
    expect(blocked.result).toMatchObject({ ok: false, code: "TEMPLATE_IN_USE", message: expect.stringContaining("第二幕") });
    expect(blocked.document).toBeUndefined();
    expect(doc).toEqual(before);
  });

  it("按整批最终关系拒绝互相引用", () => {
    const doc = paired();
    const [a, b] = doc.motion.actionSequences;
    const ref = (s: ActionSequenceConfig) => buildSequenceRefBlock(s, { id: "ref", atMs: 0 });
    const plan = update(doc, { ...a, blocks: [ref(b)] }, { ...b, blocks: [ref(a)] });
    expect(plan.result).toMatchObject({ ok: false, code: "VALIDATION_FAILED", message: expect.stringContaining("循环引用") });
    expect(plan.document).toBeUndefined();
  });

  it("源序列被删后再创建错峰动作不占用旧快照中的编号", () => {
    const doc = documentOf();
    doc.setup.controlledObjects.push(makeObject(2, "B"));
    const source = rise(6, "即将删除");
    const parent = { ...existing, blocks: [buildSequenceRefBlock(source, { id: "r", atMs: 0 })] };
    doc.motion.actionSequences = [parent, source];
    const deleted = remove(doc, 6).document!;
    const created = create(deleted, {
      ...withoutId(existing), name: "新造型",
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 100 } },
        { id: "b", kind: "pose", objectId: 2, atMs: 100_000, pose: { v1: 200 } },
      ],
    });
    expect(created.result).toMatchObject({ ok: true, ids: [7] });
    expect(created.document!.motion.actionSequences[0]).toBe(parent);
  });

  it("不接受成员或时长与实际运动内容不符的引用块", () => {
    const doc = paired();
    doc.setup.controlledObjects.push(makeObject(2, "B"));
    const source = rise(6, "来源");
    doc.motion.actionSequences[1] = source;
    const ref = buildSequenceRefBlock(source, { id: "r", atMs: 0 });
    for (const fields of [{ orderedObjectIds: [2] }, { durationMs: 10 }]) {
      const plan = update(doc, { ...existing, blocks: [{ ...ref, ...fields }] });
      expect(plan.result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
      expect(plan.document).toBeUndefined();
    }
  });

  it("父序列排在来源之前也使用本批更新的最终来源", () => {
    const doc = paired();
    const source = rise(6, "原来源");
    const parent = { ...existing, blocks: [buildSequenceRefBlock(source, { id: "r", atMs: 0 })] };
    doc.motion.actionSequences = [parent, source];
    const next = update(doc, { ...parent, note: "修改" }, rise(6, "新来源"));
    expect(next.document!.motion.actionSequences[0].blocks[0]).toMatchObject({ content: { name: "新来源" } });
    expect(parent.blocks[0].content.name).toBe("原来源");
  });

  it("同步错峰造型的直接和嵌套引用，改回同刻后也跟随", () => {
    const document = documentOf();
    document.setup.controlledObjects.push(makeObject(2, "B"));
    const source: ActionSequenceConfig = { ...existing, blocks: [
      { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 100 } },
      { id: "b", kind: "pose", objectId: 2, atMs: 0, pose: { v1: 200 } },
    ] };
    const parent = { ...existing, id: 6, name: "父", blocks: [buildSequenceRefBlock(source, { id: "r", atMs: 0 })] };
    const outer = { ...existing, id: 7, name: "外", blocks: [buildSequenceRefBlock(parent, { id: "s", atMs: 0 })] };
    document.motion.actionSequences = [source, parent, outer];
    const rates = { 2: { speed: 20, acceleration: 10 } };
    const plan = update(document, {
      ...source, blocks: [source.blocks[0], { ...source.blocks[1], atMs: 100_000 }], transitionDefaultsByObject: rates,
    });
    expect(plan.result.ok).toBe(true);
    const saved = plan.document!;
    const ref = { durationMs: 100_000, content: { transitionDefaultsByObject: rates } };
    expect(saved.motion.actionSequences[1].blocks[0]).toMatchObject(ref);
    expect(saved.motion.actionSequences[2].blocks[0]).toMatchObject({ content: { blocks: [ref] } });
    const again = update(saved, source);
    expect(again.document?.motion.actionSequences[2]).toEqual(outer);
  });

});
