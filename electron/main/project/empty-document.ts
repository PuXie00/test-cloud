import {
  PROJECT_FORMAT_VERSION,
  toStoredSchemaVersion,
} from '../../../shared/project/project-format'
import type { ProjectDocumentLike } from './types'

/** 当前格式写进文件的 schemaVersion */
const currentSchemaVersion = (): string => toStoredSchemaVersion(PROJECT_FORMAT_VERSION)

export const createEmptyDocument = (meta: {
  id: string
  name: string
  author: string
}): ProjectDocumentLike => {
  const now = new Date().toISOString()
  return {
    schemaVersion: currentSchemaVersion(),
    meta: {
      id: meta.id,
      name: meta.name,
      createdAt: now,
      modifiedAt: now,
      author: meta.author,
      status: 'draft',
      wizard: {
        currentStep: 'objects',
        completedSteps: [],
        skippedSteps: [],
        simulationOnly: true,
        wizardCompleted: false,
      },
    },
    setup: { plcs: [], motors: [], controlledObjects: [], alignment: {} },
    motion: { actionSequences: [], programs: [] },
    rules: { rules: [] },
    view: {
      target: [0, 0, 0],
      alpha: -Math.PI / 4,
      beta: Math.PI / 3,
      zoomRadius: 14,
      orthoHalfHeight: 7,
      preset: 'persp',
      focalLengthMm: 50,
      gridSize: 20,
    },
    snapshots: [],
  }
}
