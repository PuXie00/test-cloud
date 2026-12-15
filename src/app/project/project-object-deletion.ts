import { keepLayoutOffsets } from "./action-sequence/preset-layout";
import { getPresetDefinition } from "./action-sequence/preset-registry";
import { sequenceObjectIds } from "./action-sequence/sequence-object-ids";
import {
  reconcileSegmentConfigs,
  resolveActionSequence,
} from "./action-sequence/resolve-sequence";
import { refContentAsSequence } from "./action-sequence/sequence-ref";
import { remountPose } from "./object-mount";
import { reconcileChannelTransitions } from "./program-channels";
import { removeSafetyGroupMembers, type SafetyGroupRemovalImpact } from "./safety-group-members";
import type {
  ActionSequenceConfig,
  ControlledObjectConfig,
  MotorConfig,
  ProgramConfig,
  ProjectDocument,
  ProjectSetup,
  SceneGroupConfig,
  TimelineBlock,
} from "./project-document-types";

export type ObjectDeletionImpact = {
  stateId: string;
  objectIds: number[];
  objectNames: string[];
  /** 父物体被删、将解除挂载（保持世界位置）的子物体名称 */
  detachedChildNames: string[];
  motorBindingCount: number;
  alignmentCount: number;
  sceneGroupCount: number;
  sceneGroupMemberCount: number;
  safetyGroups?: SafetyGroupRemovalImpact;
  sequenceCount: number;
  trackCount: number;
  blockCount: number;
  emptySequenceIds: number[];
  affectedRuleIds: string[];
};

const objectKeyMatchesDeletedId = (key: string, deletedIds: Set<number>): boolean => {
  const numericKey = Number(key);
  return Number.isInteger(numericKey) && deletedIds.has(numericKey);
};

const hasDeletedTransitionDefaults = (sequence: ActionSequenceConfig, deletedIds: Set<number>) =>
  sequence.transitionDefaultsByObject !== undefined &&
  Object.keys(sequence.transitionDefaultsByObject).some((key) => objectKeyMatchesDeletedId(key, deletedIds));

const resolveDeletedIds = (
  document: ProjectDocument,
  objectIds: readonly number[],
): { deletedIds: Set<number>; objectIds: number[]; objectNames: string[] } => {
  const requested = new Set(objectIds);
  const objectIdsOut: number[] = [];
  const objectNames: string[] = [];
  for (const object of document.setup.controlledObjects) {
    if (!requested.has(object.id)) continue;
    objectIdsOut.push(object.id);
    objectNames.push(object.name);
  }
  return { deletedIds: new Set(objectIdsOut), objectIds: objectIdsOut, objectNames };
};

export const analyzeObjectDeletion = (
  document: ProjectDocument,
  objectIds: readonly number[],
  stateId: string,
): ObjectDeletionImpact => {
  const { deletedIds, objectIds: resolvedIds, objectNames } = resolveDeletedIds(
    document,
    objectIds,
  );

  const detachedChildNames = orphanedChildren(document.setup.controlledObjects, deletedIds).map(
    (object) => object.name,
  );

  let motorBindingCount = 0;
  for (const motor of document.setup.motors) {
    if (motor.controlledObjectId != null && deletedIds.has(motor.controlledObjectId)) {
      motorBindingCount += 1;
    }
  }

  let alignmentCount = 0;
  for (const key of Object.keys(document.setup.alignment)) {
    if (objectKeyMatchesDeletedId(key, deletedIds)) alignmentCount += 1;
  }

  let sceneGroupCount = 0;
  let sceneGroupMemberCount = 0;
  for (const group of document.setup.scene?.groups ?? []) {
    let groupHit = false;
    for (const memberId of group.objectIds) {
      if (!deletedIds.has(memberId)) continue;
      groupHit = true;
      sceneGroupMemberCount += 1;
    }
    if (groupHit) sceneGroupCount += 1;
  }

  let sequenceCount = 0;
  let trackCount = 0;
  let blockCount = 0;
  const emptySequenceIds: number[] = [];
  for (const sequence of document.motion.actionSequences) {
    const referenced = sequenceObjectIds(sequence);
    const removed = [...referenced].filter((objectId) => deletedIds.has(objectId));
    if (removed.length === 0 && !hasDeletedTransitionDefaults(sequence, deletedIds)) continue;
    sequenceCount += 1;
    trackCount += removed.length;
    blockCount += sequence.blocks.filter((block) =>
      blockReferencesDeletedObject(block, deletedIds),
    ).length;
    const stripped = stripSequenceObjects(sequence, deletedIds);
    if (sequenceIsEmpty(stripped) && stripped !== sequence) {
      emptySequenceIds.push(sequence.id);
    }
  }

  return {
    stateId,
    objectIds: resolvedIds,
    objectNames,
    detachedChildNames,
    motorBindingCount,
    alignmentCount,
    sceneGroupCount,
    sceneGroupMemberCount,
    safetyGroups: removeSafetyGroupMembers(document.setup.safetyGroup, deletedIds)?.impact,
    sequenceCount,
    trackCount,
    blockCount,
    emptySequenceIds,
    affectedRuleIds: [],
  };
};

/** 父物体被删、自身保留的子物体 */
const orphanedChildren = (
  objects: readonly ControlledObjectConfig[],
  deletedIds: Set<number>,
): ControlledObjectConfig[] =>
  objects.filter(
    (object) =>
      !deletedIds.has(object.id) && object.parentId != null && deletedIds.has(object.parentId),
  );

/** 删除父物体：子物体解除挂载，按删除前的挂载链换算回世界坐标 */
const detachOrphanedChildren = (
  objects: readonly ControlledObjectConfig[],
  deletedIds: Set<number>,
): Map<number, ControlledObjectConfig> => {
  const detached = new Map<number, ControlledObjectConfig>();
  for (const child of orphanedChildren(objects, deletedIds)) {
    const pose = remountPose(objects, child.id, null);
    if (!pose) continue;
    const { parentId: _parentId, ...rest } = child;
    detached.set(child.id, { ...rest, position: pose.position, rotation: pose.rotation });
  }
  return detached;
};

const unbindMotor = (motor: MotorConfig, deletedIds: Set<number>): MotorConfig => {
  if (motor.controlledObjectId == null || !deletedIds.has(motor.controlledObjectId)) {
    return motor;
  }
  return { ...motor, controlledObjectId: null, axisKey: null };
};

const filterGroupMembers = (
  group: SceneGroupConfig,
  deletedIds: Set<number>,
): SceneGroupConfig => {
  if (!group.objectIds.some((id) => deletedIds.has(id))) return group;
  return {
    ...group,
    objectIds: group.objectIds.filter((id) => !deletedIds.has(id)),
  };
};

const blockReferencesDeletedObject = (
  block: TimelineBlock,
  deletedIds: Set<number>,
): boolean => {
  if (block.kind === "pose" || block.kind === "instruction") {
    return deletedIds.has(block.objectId);
  }
  return block.orderedObjectIds.some((objectId) => deletedIds.has(objectId));
};

const sequenceIsEmpty = (sequence: ActionSequenceConfig): boolean =>
  sequence.blocks.length === 0;

const stripPresetParticipants = (
  block: Extract<TimelineBlock, { kind: "static-preset" | "dynamic-preset" }>,
  deletedIds: Set<number>,
): TimelineBlock | null => {
  const definition = getPresetDefinition(block.presetId);
  if (!definition) return null;
  const keep = block.orderedObjectIds.map((objectId) => !deletedIds.has(objectId));
  const orderedObjectIds = block.orderedObjectIds.filter((_, index) => keep[index]);
  if (orderedObjectIds.length < definition.minObjects) return null;
  if (orderedObjectIds.length === block.orderedObjectIds.length) return block;
  // 按坐标排过的预设：剩下的物体保持原来的间距比例
  return block.layout
    ? { ...block, orderedObjectIds, layout: keepLayoutOffsets(block.layout, keep) }
    : { ...block, orderedObjectIds };
};

const reconcileStrippedSequence = (sequence: ActionSequenceConfig): ActionSequenceConfig => {
  try {
    const resolved = resolveActionSequence(sequence);
    return {
      ...sequence,
      segments: reconcileSegmentConfigs(resolved.segments, sequence.segments),
    };
  } catch {
    return { ...sequence, segments: [] };
  }
};

const stripSequenceObjects = (
  sequence: ActionSequenceConfig,
  deletedIds: Set<number>,
): ActionSequenceConfig => {
  if (![...sequenceObjectIds(sequence)].some((objectId) => deletedIds.has(objectId))) {
    return sequence;
  }
  const blocks: TimelineBlock[] = [];
  for (const block of sequence.blocks) {
    if (block.kind === "pose" || block.kind === "instruction") {
      if (!deletedIds.has(block.objectId)) blocks.push(block);
      continue;
    }
    // 引用的序列：里面的内容一样去掉删掉的物体，什么都不剩就不要这个引用
    if (block.kind === "sequence-ref") {
      const content = stripSequenceObjects(refContentAsSequence(block.content), deletedIds);
      if (content.blocks.length === 0) continue;
      blocks.push({
        ...block,
        orderedObjectIds: block.orderedObjectIds.filter((objectId) => !deletedIds.has(objectId)),
        content: { ...block.content, blocks: content.blocks, segments: content.segments },
      });
      continue;
    }
    const nextBlock = stripPresetParticipants(block, deletedIds);
    if (nextBlock) blocks.push(nextBlock);
  }
  return reconcileStrippedSequence({ ...sequence, blocks });
};

const stripDeletedProgramReferences = (
  programs: ProgramConfig[],
  droppedSequenceIds: Set<number>,
  deletedIds: Set<number>,
): ProgramConfig[] => {
  let changed = false;
  const nextPrograms = programs.map((program) => {
    let programChanged = false;
    const chapters = program.chapters.map((chapter) => {
      const items = droppedSequenceIds.size
        ? chapter.items.filter((item) => !droppedSequenceIds.has(item.refId))
        : chapter.items;
      const next = reconcileChannelTransitions(
        items.length === chapter.items.length ? chapter : { ...chapter, items },
        items,
        deletedIds,
      );
      if (next === chapter) return chapter;
      programChanged = true;
      changed = true;
      return next;
    });
    return programChanged ? { ...program, chapters } : program;
  });
  return changed ? nextPrograms : programs;
};

const applySetupDeletion = (
  setup: ProjectSetup,
  deletedIds: Set<number>,
): ProjectSetup => {
  const detached = detachOrphanedChildren(setup.controlledObjects, deletedIds);
  const controlledObjects = setup.controlledObjects
    .filter((object) => !deletedIds.has(object.id))
    .map((object) => detached.get(object.id) ?? object);
  const objectsChanged = controlledObjects.length !== setup.controlledObjects.length;

  let motorsChanged = false;
  const motors = setup.motors.map((motor) => {
    const next = unbindMotor(motor, deletedIds);
    if (next !== motor) motorsChanged = true;
    return next;
  });

  let alignmentChanged = false;
  const alignment: ProjectSetup["alignment"] = {};
  for (const [key, record] of Object.entries(setup.alignment)) {
    if (objectKeyMatchesDeletedId(key, deletedIds)) {
      alignmentChanged = true;
      continue;
    }
    alignment[key] = record;
  }

  let scene = setup.scene;
  let sceneChanged = false;
  if (setup.scene?.groups) {
    let groupsChanged = false;
    const groups = setup.scene.groups.map((group) => {
      const next = filterGroupMembers(group, deletedIds);
      if (next !== group) groupsChanged = true;
      return next;
    });
    if (groupsChanged) {
      scene = { ...setup.scene, groups };
      sceneChanged = true;
    }
  }

  const safetyGroups = removeSafetyGroupMembers(setup.safetyGroup, deletedIds);
  if (!objectsChanged && !motorsChanged && !alignmentChanged && !sceneChanged && !safetyGroups) {
    return setup;
  }

  return {
    ...setup,
    controlledObjects: objectsChanged ? controlledObjects : setup.controlledObjects,
    motors: motorsChanged ? motors : setup.motors,
    alignment: alignmentChanged ? alignment : setup.alignment,
    ...(sceneChanged ? { scene } : {}),
    ...(safetyGroups ? { safetyGroup: safetyGroups.groups } : {}),
  };
};

export const applyObjectDeletion = (
  document: ProjectDocument,
  objectIds: readonly number[],
): ProjectDocument => {
  const { deletedIds } = resolveDeletedIds(document, objectIds);
  if (deletedIds.size === 0) return document;

  const setup = applySetupDeletion(document.setup, deletedIds);

  let sequencesChanged = false;
  const droppedSequenceIds = new Set<number>();
  const actionSequences: ActionSequenceConfig[] = [];
  for (const sequence of document.motion.actionSequences) {
    let next = stripSequenceObjects(sequence, deletedIds);
    if (sequenceIsEmpty(next) && next !== sequence) {
      droppedSequenceIds.add(sequence.id);
      sequencesChanged = true;
      continue;
    }
    if (hasDeletedTransitionDefaults(next, deletedIds)) {
      const { transitionDefaultsByObject, ...rest } = next;
      const remaining = { ...transitionDefaultsByObject };
      for (const id of deletedIds) delete remaining[id];
      next = Object.keys(remaining).length ? { ...rest, transitionDefaultsByObject: remaining } : rest;
    }
    if (next !== sequence) sequencesChanged = true;
    actionSequences.push(next);
  }

  const programs = stripDeletedProgramReferences(
    document.motion.programs,
    droppedSequenceIds,
    deletedIds,
  );
  const programsChanged = programs !== document.motion.programs;

  const motionChanged = sequencesChanged || programsChanged;
  const motion = motionChanged
    ? {
        ...document.motion,
        actionSequences: sequencesChanged
          ? actionSequences
          : document.motion.actionSequences,
        programs: programsChanged ? programs : document.motion.programs,
      }
    : document.motion;

  if (setup === document.setup && motion === document.motion) {
    return document;
  }

  return {
    ...document,
    setup,
    motion,
  };
};
