import { createContext, useContext } from "react";
import type { CapturedPoseRequest } from "@/app/project/capture-pose-sequence";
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

/** 位姿存成什么名字、放到节目列表哪里；不写的按默认：自动取名，当前章节 F1 队尾 */
export type CapturedPosePlacement = {
  name?: string;
  chapterId?: string;
  /** 弹窗明确提示新建首章后，才允许随位姿一起创建。 */
  createFirstChapter?: boolean;
  channelIndex?: number;
  /** 插到这一条前面；不写就是队尾 */
  beforeEntryId?: string;
};

/** 存位姿的结果，靠它告诉操作员存到了哪里、为什么没存 */
export type CapturedPoseResult =
  | { saved: true; sequenceId: number; name: string; chapterName: string; channelIndex: number }
  | { saved: false; reason: string };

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
  addCapturedPoseSequence: (request: CapturedPoseRequest, placement?: CapturedPosePlacement) => CapturedPoseResult;
  removeItem: (chapterId: string, entryId: string) => boolean;
  /** 在本通道的队列里前移或后移一条 */
  moveItemInChannel: (chapterId: string, entryId: string, direction: -1 | 1) => boolean;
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
