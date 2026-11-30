import { createContext, useContext } from "react";
import type { ModelPose } from "@/app/project/action-sequence/types";
import type { ProgramItemRunOptions } from "@/app/project/project-document-types";
import type { ChapterItem, Program } from "../components/program-panel/program-data";

export type PageItems = {
  /** 这一页所属章节；推子槽按它和章节内序号认节目项 */
  chapterId: string;
  /** 这一页第一个槽在章节内的序号 */
  startIndex: number;
  sequences: ChapterItem[];
};

export type ProgramContextValue = {
  program: Program;
  currentChapterId: string;
  currentPageIndex: number;
  totalPages: number;
  pageItems: PageItems;
  setProgramItemNote: (programId: string, chapterId: string, index: number, refId: number, text: string) => boolean;
  setCurrentChapter: (chapterId: string) => void;
  nextPage: () => void;
  prevPage: () => void;
  addChapter: () => void;
  removeChapter: (chapterId: string) => void;
  renameChapter: (chapterId: string, name: string) => boolean;
  reorderItemInChapter: (chapterId: string, fromIndex: number, toIndex: number) => void;
  moveItemAcrossChapter: (
    fromChapterId: string,
    fromIndex: number,
    toChapterId: string,
    toIndex: number,
  ) => void;
  addSequence: (chapterId: string) => void;
  addCapturedPoseSequence: (args: {
    objectIds: readonly number[];
    poseForObject: (objectId: number) => ModelPose | null;
  }) => void;
  removeItem: (chapterId: string, index: number) => void;
  /** 写入条目的推子槽运行选项（undefined 为全关），随工程保存 */
  setItemRunOptions: (
    chapterId: string,
    index: number,
    runOptions: ProgramItemRunOptions | undefined,
  ) => void;
  /** 工程尚无节目/章节，控制界面应显示编排指引 */
  isProgramEmpty: boolean;
  /** 最近一次非跟踪 program 写回失败原因；成功后清空 */
  lastPersistError: string | null;
};

export const ProgramContext = createContext<ProgramContextValue | null>(null);

export const useProgram = (): ProgramContextValue => {
  const value = useContext(ProgramContext);
  if (!value) throw new Error("useProgram must be used inside ProgramProvider");
  return value;
};
