import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ProjectDocument } from "@/app/project/project-document-types";

/** 执行时把工程里的这条动作换成这次要跑的：标了不参加的模型，或者引用已按起点展开。只用于计算和下发，不保存 */
export const withExecutionSequence = (document: ProjectDocument, sequence: ActionSequenceConfig): ProjectDocument =>
  document.motion.actionSequences.includes(sequence) ? document : {
    ...document,
    motion: {
      ...document.motion,
      actionSequences: document.motion.actionSequences.map((item) => (item.id === sequence.id ? sequence : item)),
    },
  };
