import type { AiTemplateMutation, AiWriteResult } from "@shared/ai-bridge/types";
import { isValidSetupEntityId } from "@/app/pages/console/hooks/setup-entity-id";
import { rotaryAxesOfSetup, withRotaryApproaches } from "@/app/project/action-sequence/rotary-approach";
import { allocateSequenceIds, collectUsedSequenceIds } from "@/app/project/action-sequence/sequence-id";
import { actionSequencePathIsClosed, SEQUENCE_LOOP_DISABLED_HINT } from "@/app/project/action-sequence/sequence-loop";
import { normalizeSequenceName, sequenceNameError } from "@/app/project/action-sequence/sequence-name";
import {
  refContentExtent,
  referencedSequenceIds,
  refreshSequenceRefs,
  wouldCreateRefCycle,
} from "@/app/project/action-sequence/sequence-ref";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { departsSeparately } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import { hasBlockingSequenceIssues } from "@/app/project/action-sequence/validate-sequence";
import { areSemanticallyEqual } from "@/app/project/project-configuration-history";
import { assertActionSequenceStructure } from "@/app/project/project-document-assert";
import type { ProjectDocument } from "@/app/project/project-document-types";
import { validateProjectDocument } from "@/app/project/project-document-validate";
import { validateAuthoredSequence } from "@/app/project/project-motion-readiness";

type Failure = Extract<AiWriteResult, { ok: false }>;
type AiTemplatePlan = {
  result: AiWriteResult;
  /** 只在整批通过且内容有变化时设置。 */
  document?: ProjectDocument;
};

const failure = (code: Failure["code"], message: string, issues?: Failure["issues"]): Failure =>
  ({ ok: false, code, message, ...(issues ? { issues } : {}) });
const reject = (...args: Parameters<typeof failure>): AiTemplatePlan => ({ result: failure(...args) });
const missing = (id: number) => failure("TEMPLATE_NOT_FOUND", `找不到动作序列 ${id}`);
const invalid = (message: string) => reject("INVALID_SEQUENCE", message);
const describe = (err: unknown) => err instanceof Error ? err.message : String(err);

const checkIds = (ids: number[]) =>
  Array.isArray(ids) && ids.length > 0 && ids.every(isValidSetupEntityId);

export const queryAiTemplates = (document: ProjectDocument, ids: number[]): AiWriteResult => {
  if (!checkIds(ids)) return failure("INVALID_SEQUENCE", "ids 必须是非空的动作序列编号数组");
  const library = new Map(document.motion.actionSequences.map(item => [item.id, item]));
  const templates: ActionSequenceConfig[] = [];
  for (const id of ids) {
    const sequence = library.get(id);
    if (!sequence) return missing(id);
    templates.push(sequence);
  }
  return { ok: true, kind: "query-templates", templates };
};

const removeTemplates = (document: ProjectDocument, ids: number[]): AiTemplatePlan => {
  if (!checkIds(ids)) return invalid("ids 必须是非空的动作序列编号数组");
  const removed = new Set(ids);
  if (removed.size !== ids.length) return invalid("删除的动作序列编号不能重复");
  const { motion } = document;
  const existing = new Set(motion.actionSequences.map(item => item.id));
  for (const id of ids) if (!existing.has(id)) return { result: missing(id) };
  for (const program of motion.programs) {
    for (const chapter of program.chapters) {
      const item = chapter.items.find(entry => removed.has(entry.refId));
      if (item) {
        return reject("TEMPLATE_IN_USE",
          `节目「${program.name}」章节「${chapter.name}」的条目 ${item.entryId} 仍引用动作序列 ${item.refId}`);
      }
    }
  }
  // 序列之间的引用自带快照，删除源序列不改变原编排。
  const actionSequences = motion.actionSequences.filter(item => !removed.has(item.id));
  return {
    result: { ok: true, kind: "delete-templates" },
    document: { ...document, motion: { ...motion, actionSequences } },
  };
};

/** 已删除的源可能仍保存在嵌套引用中，复用编号会让旧快照跟随无关的新动作。 */
const allocateTemplateIds = (sequences: ActionSequenceConfig[], count: number) => {
  const used = collectUsedSequenceIds(sequences);
  const reserve = (blocks: TimelineBlock[]) => {
    for (const block of blocks) {
      if (block.kind !== "sequence-ref") continue;
      used.add(block.sequenceId);
      reserve(block.content.blocks);
    }
  };
  for (const item of sequences) reserve(item.blocks);
  return allocateSequenceIds(used, count);
};

/** 推子按外层成员列表占用设备，执行按快照展开，二者必须一致。 */
const checkReferenceExtents = (blocks: TimelineBlock[]): string | null => {
  for (const block of blocks) {
    if (block.kind !== "sequence-ref") continue;
    const nested = checkReferenceExtents(block.content.blocks);
    if (nested) return nested;
    const { objectIds, durationMs } = refContentExtent(block.content);
    const members = [...block.orderedObjectIds].sort((a, b) => a - b);
    if (block.durationMs !== durationMs || !areSemanticallyEqual(members, objectIds)) {
      return `引用块 ${block.id} 的模型或时长与引用内容不一致`;
    }
  }
  return null;
};

/** JSON 回读时可选字段的 undefined 会丢失。保留未改动作的对象，避免误触草稿锁和推子锁。 */
const sameTemplate = (prior: ActionSequenceConfig, item: ActionSequenceConfig): boolean =>
  prior === item || areSemanticallyEqual(JSON.parse(JSON.stringify(prior)), item);

/** 同批引用先使用最终版本，库中原有的错峰引用沿用原来的逐层刷新规则。 */
const refreshAffected = (
  library: Map<number, ActionSequenceConfig>,
  previous: Map<number, ActionSequenceConfig>,
  submitted: Map<number, ActionSequenceConfig>,
): ActionSequenceConfig[] => {
  const affected = new Map<number, ActionSequenceConfig>();
  for (const item of refreshSequenceRefs([...submitted.values()], library)) {
    const prior = previous.get(item.id);
    if (prior && sameTemplate(prior, item)) {
      library.set(item.id, prior);
      continue;
    }
    library.set(item.id, item);
    if ([item, prior].some(seq => seq && (departsSeparately(seq) || hasStaggeredRefs(seq)))) {
      affected.set(item.id, item);
    }
  }
  if (!affected.size) return [...library.values()];
  const parents = new Map<number, ActionSequenceConfig[]>();
  for (const item of library.values()) {
    for (const id of referencedSequenceIds(item)) {
      const list = parents.get(id) ?? [];
      list.push(item);
      parents.set(id, list);
    }
  }
  for (const id of affected.keys()) {
    for (const parent of parents.get(id) ?? []) affected.set(parent.id, parent);
  }
  return refreshSequenceRefs([...library.values()], affected);
};

const putTemplates = (
  document: ProjectDocument,
  request: Exclude<AiTemplateMutation, { kind: "delete-templates" }>,
): AiTemplatePlan => {
  const { templates, kind } = request;
  if (!Array.isArray(templates) || !templates.length) return invalid("templates 必须是非空数组");
  const sequences = document.motion.actionSequences;
  const previous = new Map(sequences.map(item => [item.id, item]));
  const submitted = new Map<number, ActionSequenceConfig>();
  const rotaryAxes = rotaryAxesOfSetup(document.setup);
  const creating = kind === "create-templates";
  const allocated = creating ? allocateTemplateIds(sequences, templates.length) : [];

  for (const [index, raw] of templates.entries()) {
    const path = `templates[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid(`${path} 必须是动作序列对象`);
    if (creating && "id" in raw) return invalid(`${path} 创建时不能指定 id`);
    const input = creating ? { ...raw, id: allocated[index] } : raw;
    try {
      assertActionSequenceStructure(input, path);
    } catch (err) {
      return invalid(describe(err));
    }
    const item = input as ActionSequenceConfig;
    if (!creating && !previous.has(item.id)) return { result: missing(item.id) };
    if (submitted.has(item.id)) return invalid(`动作序列编号 ${item.id} 重复`);
    const blockIds = new Set<string>();
    for (const block of item.blocks) {
      if (blockIds.has(block.id)) return reject("VALIDATION_FAILED", `${path} 块 id 重复：${block.id}`);
      blockIds.add(block.id);
    }
    submitted.set(item.id, withRotaryApproaches({ ...item, name: normalizeSequenceName(item.name) }, rotaryAxes));
  }

  // 先腾出待修改的所有名字，允许两条动作在同一批中交换名称。
  const names = new Set(sequences.filter(item => !submitted.has(item.id)).map(item => normalizeSequenceName(item.name)));
  const library = new Map([...previous, ...submitted]);
  for (const [id, item] of submitted) {
    const error = sequenceNameError(item.name, names.has(item.name) ? [item.name] : []);
    if (error) return reject("VALIDATION_FAILED", `动作序列 ${id}：${error}`);
    names.add(item.name);
    for (const block of item.blocks) {
      if (block.kind !== "sequence-ref") continue;
      const source = library.get(block.sequenceId);
      if (source && wouldCreateRefCycle(id, source, library)) {
        return reject("VALIDATION_FAILED", `动作序列 ${id} 与 ${source.id} 存在循环引用`);
      }
    }
  }
  const result: AiWriteResult = creating
    ? { ok: true, kind: "create-templates", ids: allocated }
    : { ok: true, kind: "update-templates" };
  const actionSequences = refreshAffected(library, previous, submitted);
  if (actionSequences.every(item => item === previous.get(item.id))) return { result };
  const next = { ...document, motion: { ...document.motion, actionSequences } };
  const check = validateProjectDocument(next);
  if (!check.ok) return reject("VALIDATION_FAILED", check.errors.join("；"));
  for (const item of actionSequences) {
    if (item === previous.get(item.id)) continue;
    const refError = checkReferenceExtents(item.blocks);
    if (refError) return reject("VALIDATION_FAILED", `动作序列 ${item.id}：${refError}`);
    const issues = validateAuthoredSequence(item, next);
    if (hasBlockingSequenceIssues(issues)) {
      const first = issues.find(issue => issue.severity === "error");
      return reject("VALIDATION_FAILED", `动作序列 ${item.id}：${first?.message ?? "校验失败"}`, issues);
    }
    if (item.loop && !actionSequencePathIsClosed(item)) {
      return reject("VALIDATION_FAILED", `动作序列 ${item.id}：${SEQUENCE_LOOP_DISABLED_HINT}`);
    }
  }
  return { result, document: next };
};

export const planAiTemplateMutation = (document: ProjectDocument, request: AiTemplateMutation): AiTemplatePlan => {
  try {
    if (request.kind === "delete-templates") return removeTemplates(document, request.ids);
    return putTemplates(document, request);
  } catch (err) {
    return reject("VALIDATION_FAILED", describe(err));
  }
};
