import type { ProjectDocumentLike, ProjectResult } from './types'

/** The editor owns the draft format. The base identifies the sequence it was edited against. */
export type SequenceDraftRecovery = {
  sequenceId: number
  base: unknown
  draft: unknown
}

export type RecoveryCapture = {
  document: ProjectDocumentLike
  drafts: SequenceDraftRecovery[]
  baseRevision?: string | null
}

export type RecoveryPoint = {
  id: string
  createdAt: string
  label?: string
  kind: 'auto' | 'manual'
  draftCount: number
  baseRevision: string | null
}

export type RecoveryState = {
  point: RecoveryPoint
  capture: RecoveryCapture
}

type ProjectName = { name: string }
type RecoveryTarget = ProjectName & { id: string }

export type ProjectRecoveryAPI = {
  write: (params: ProjectName & { capture: RecoveryCapture }) => Promise<ProjectResult<RecoveryPoint>>
  latest: (params: ProjectName) => Promise<ProjectResult<RecoveryState | null>>
  discard: (params: ProjectName) => Promise<ProjectResult<null>>
  backup: (params: ProjectName & { label?: string; capture?: RecoveryCapture }) => Promise<ProjectResult<RecoveryPoint>>
  read: (params: RecoveryTarget) => Promise<ProjectResult<RecoveryState>>
  resume: (params: RecoveryTarget) => Promise<ProjectResult<RecoveryState>>
  restore: (params: RecoveryTarget & { asCopy: boolean; capture?: RecoveryCapture }) =>
    Promise<ProjectResult<{ name: string; state: RecoveryState }>>
  export: (params: RecoveryTarget) => Promise<ProjectResult<{ filePath: string }>>
}
