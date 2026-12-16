import { createContext, useContext } from "react";
import type { ModelPose } from "@/app/project/action-sequence/types";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import type { ProgramItemRunOptions } from "@/app/project/project-document-types";
import type { ChapterItem, Program } from "../components/program-panel/program-data";

export type PageItems = {
  chapterId: string;
  startIndex: number;
  sequences: ChapterItem[];
  channelNotes?: readonly string[];
  channelTransitions?: readonly ChannelTransitionConfig[];
  selectedEntries?: Readonly<Record<number, string>>;
};

export type ProgramContextValue = {
  program: Program;
  currentChapterId: string;
  pageItems: PageItems;
  setProgramItemNote: (programId: string, chapterId: string, index: number, refId: number, text: string, entryId?: string) => boolean;
  setCurrentChapter: (chapterId: string) => void;
  selectChannelEntry: (chapterId: string, channelIndex: number, entryId: string) => void;
  moveItemToChannel: (fromChapterId: string, fromIndex: number, toChapterId: string, channelIndex: number, expectedEntryId?: string) => void;
  addChapter: () => void;
  removeChapter: (chapterId: string) => void;
  renameChapter: (chapterId: string, name: string) => boolean;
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
    expectedEntryId?: string,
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
