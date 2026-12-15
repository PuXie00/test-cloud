import { mountAncestorIds } from "./object-mount";
import { checkProgramChannelFields } from "./program-channels";
import { assertChannelTransitions, assertSafetyGroups } from "./project-document-assert";
import type { ProjectDocument } from "./project-document-types";

export type ValidationResult = { ok: boolean; errors: string[] };

export const validateProjectDocument = (doc: ProjectDocument): ValidationResult => {
  const errors: string[] = [];
  const objectById = new Map(doc.setup.controlledObjects.map((o) => [o.id, o]));
  const seqIds = new Set(doc.motion.actionSequences.map((s) => s.id));

  for (const motor of doc.setup.motors) {
    if (motor.controlledObjectId == null) continue;
    const obj = objectById.get(motor.controlledObjectId);
    if (!obj) {
      errors.push(
        `motor ${motor.id}: unknown controlledObjectId ${motor.controlledObjectId}`,
      );
      continue;
    }
    if (!motor.axisKey) continue;
    if (!obj.driveAxes.some((a) => a.key === motor.axisKey)) {
      errors.push(
        `motor ${motor.id} axisKey "${motor.axisKey}" not on object ${obj.id}`,
      );
    }
  }

  for (const object of doc.setup.controlledObjects) {
    const parentId = object.parentId;
    if (parentId == null) continue;
    if (parentId === object.id) {
      errors.push(`object ${object.id}: mounted on itself`);
    } else if (!objectById.has(parentId)) {
      errors.push(`object ${object.id}: unknown parentId ${parentId}`);
    } else if (mountAncestorIds(doc.setup.controlledObjects, parentId).includes(object.id)) {
      errors.push(`object ${object.id}: mount cycle via parentId ${parentId}`);
    }
  }

  for (const key of Object.keys(doc.setup.alignment)) {
    const objectId = Number(key);
    if (!Number.isInteger(objectId) || !objectById.has(objectId)) {
      errors.push(`alignment: unknown object ${key}`);
    }
  }

  for (const group of doc.setup.scene?.groups ?? []) {
    for (const objectId of group.objectIds) {
      if (!objectById.has(objectId)) {
        errors.push(`scene group ${group.id}: unknown object ${objectId}`);
      }
    }
  }

  if (doc.setup.safetyGroup !== undefined) {
    const models = doc.setup.controlledObjects.filter((object) => object.controlType !== 0);
    try {
      assertSafetyGroups(doc.setup.safetyGroup, "setup.safetyGroup", new Set(models.map((object) => object.id)));
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const pushUnknownSequenceObject = (sequenceId: number, objectId: number | string) => {
    errors.push(`sequence ${sequenceId}: unknown object ${objectId}`);
  };

  for (const seq of doc.motion.actionSequences) {
    for (const key of Object.keys(seq.transitionDefaultsByObject ?? {})) {
      if (!objectById.has(Number(key))) pushUnknownSequenceObject(seq.id, key);
    }
    for (const block of seq.blocks) {
      if (block.kind === "pose" || block.kind === "instruction") {
        if (!objectById.has(block.objectId)) {
          pushUnknownSequenceObject(seq.id, block.objectId);
        }
        continue;
      }
      for (const objectId of block.orderedObjectIds) {
        if (!objectById.has(objectId)) {
          pushUnknownSequenceObject(seq.id, objectId);
        }
      }
    }
  }

  for (const program of doc.motion.programs) {
    for (const chapter of program.chapters) {
      checkProgramChannelFields(chapter.channelNotes, chapter.items, (field, message) =>
        errors.push(`program ${program.id} chapter ${chapter.id} ${field}: ${message}`),
      );
      try {
        assertChannelTransitions(
          chapter.channelTransitions, chapter.items,
          `program ${program.id} chapter ${chapter.id} channelTransitions`, objectById,
        );
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
      for (const item of chapter.items) {
        if (!item || item.kind !== "sequence") {
          errors.push(`program ${program.id}: item kind must be sequence`);
          continue;
        }
        if (!seqIds.has(item.refId)) {
          errors.push(`program ${program.id}: missing sequence ref ${item.refId}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
};
