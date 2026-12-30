import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  createProjectConfigurationState,
  pushProjectHistory,
  redoProjectHistory,
  resetProjectHistory,
  restoreProjectConfiguration,
  undoProjectHistory,
  areSemanticallyEqual,
  captureProjectConfiguration,
  type ProjectConfigurationState,
  type ProjectHistoryState,
} from "./project-configuration-history";
import { AuthContext } from "@/app/auth/auth-provider";
import { documentWithRotaryApproaches } from "./action-sequence/rotary-approach";
import { applyDocumentUpdate } from "./project-document-update";
import type { ManualJogSettings, ProjectDocument } from "./project-document-types";
import { normalizeManualJog } from "./manual-jog";
import { changesCoupledSetup, COUPLED_SETUP_REASON } from "./coupled-setup-lock";
import { runningSequenceEditBlock } from "./running-sequence-lock";
import { validateProjectDocument } from "./project-document-validate";
import {
  getProjectAPI,
  hasProjectAPI,
  historyToVersionEntries,
  hydrateDocument,
  ProjectIpcError,
  summaryToRecord,
  toDocumentLike,
  unwrapResult,
} from "./project-ipc";
import {
  clearStoredCurrentFolderName,
  getStoredCurrentFolderName,
  setStoredCurrentFolderName,
} from "./project-storage";
import type { ProjectRecord } from "./project-types";
import { preloadMotorModelConfigs } from "@/app/pages/console/hooks/motor-config";
import { setLastOpenProjectAck } from "@/app/pages/console/hooks/project-verify";
import type { CppAckResult } from "@/types/electron";
import { PROJECT_FORMAT_VERSION } from "@shared/project/project-format";
import type {
  RecoveryCapture,
  RecoveryPoint,
  RecoveryState,
  SequenceDraftRecovery,
} from "@shared/project/recovery";
import { useProjectAutosave, type ProjectAutosaveStatus } from "./use-project-autosave";

export type DocumentMutationOrigin =
  | "setup"
  | "motion"
  | "program"
  | "project-command"
  | "history"
  /** 预览期间物体进入耦合，恢复本地编辑前的值，不下发预览参数。 */
  | "coupled-rollback"
  | "version-restore"
  /** 本地 AI 经 HTTP 写入（动作序列）；动作 / 节目编辑器按外部改动重新载入 */
  | "ai"
  /** 主备热备：另一台同步来的内容；编辑器按外部改动重新载入，配置按差异下发给本机 C++ */
  | "remote";

export type DocumentRevision = {
  value: number;
  origin: DocumentMutationOrigin;
};

export type ProjectUpdateResult =
  | { ok: true; changed: boolean }
  | { ok: false; changed: false; reason: string };

export type ProjectHistoryResult =
  | { ok: true; changed: boolean; label?: string }
  | { ok: false; changed: false; reason: string };

type RecoveryAction = "resume" | "open" | "cancel";
type PendingRecovery = {
  point: RecoveryPoint;
  officialReadable: boolean;
  busy?: boolean;
};
type DraftRecoveryBridge = {
  capture: () => SequenceDraftRecovery[];
  restore: (drafts: SequenceDraftRecovery[]) => void;
};

type ProjectContextValue = {
  projects: ProjectRecord[];
  currentProject: ProjectRecord | null;
  selectedProjectId: string | null;
  setSelectedProjectId: (id: string) => void;
  selectedProject: ProjectRecord | null;
  /** 内存文档相对磁盘有未保存修改 */
  isDirty: boolean;
  /** 正在保存（含截图写盘） */
  isSaving: boolean;
  loading: boolean;
  error: string | null;
  refreshProjects: () => Promise<void>;
  openProject: (idOrFolderName: string) => Promise<CppAckResult | undefined>;
  /** 每次 C++ 重新读取工程都有独立的应答，同一工程重开也不能复用上一次。 */
  controllerOpen: Promise<CppAckResult> | null;
  openOnController: (projectPath: string) => Promise<CppAckResult>;
  closeProject: () => Promise<void>;
  createProject: (name: string) => Promise<string | null>;
  saveCurrentProject: (opts?: {
    view?: ProjectDocument["view"];
    coverPngBase64?: string | null;
  }) => Promise<void>;
  saveProjectAs: (newName: string) => Promise<void>;
  /** 改工程目录名；当前打开的工程原地换名，不重新载入，动作草稿和撤销记录保留 */
  renameProject: (folderName: string, newName: string) => Promise<void>;
  deleteProject: (folderName: string) => Promise<void>;
  importProject: (overwrite?: boolean) => Promise<void>;
  exportProject: (folderName?: string) => Promise<string | null>;
  refreshHistory: (folderName?: string) => Promise<void>;
  restoreVersion: (historyId: string) => Promise<void>;
  /** 打不开的工程（版本过高、读不了）直接恢复历史版本，不打开 */
  restoreUnopenableVersion: (folderName: string, historyId: string) => Promise<void>;
  createProjectBackup: (name: string, label?: string) => Promise<void>;
  restoreProjectBackup: (name: string, id: string, asCopy: boolean) => Promise<void>;
  pendingRecovery: PendingRecovery | null;
  resolveProjectRecovery: (action: RecoveryAction) => Promise<void>;
  autosaveStatus: ProjectAutosaveStatus;
  discardProjectRecovery: (onSwitch?: boolean) => Promise<void>;
  cancelRecoveryDiscardOnSwitch: () => void;
  registerSequenceDraftRecovery: (bridge: DraftRecoveryBridge) => () => void;
  notifySequenceDraftChange: () => void;
  currentConfigurationStateId: string | null;
  documentRevision: DocumentRevision;
  canUndo: boolean;
  canRedo: boolean;
  /** 属性面板等 tracked edit 进行中（activeTransaction != null） */
  isTrackedEditActive: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  runTrackedDocumentUpdate: (
    label: string,
    updater: (document: ProjectDocument) => ProjectDocument,
    origin?: Extract<DocumentMutationOrigin, "setup" | "project-command">,
  ) => ProjectUpdateResult;
  /** 写入点动参数并标记未保存；不自动存盘，由用户手动保存工程 */
  persistManualJog: (jog: ManualJogSettings) => Promise<void>;
  beginTrackedEdit: (owner: string, label: string) => boolean;
  commitTrackedEdit: (owner: string) => ProjectUpdateResult;
  cancelTrackedEdit: (owner: string) => ProjectUpdateResult;
  undoProjectConfiguration: () => ProjectHistoryResult;
  redoProjectConfiguration: () => ProjectHistoryResult;
  updateCurrentDocument: (
    updater: (document: ProjectDocument) => ProjectDocument,
    origin?: Extract<DocumentMutationOrigin, "motion" | "program" | "ai">,
  ) => ProjectUpdateResult;
  /**
   * 主备热备：应用另一台同步来的内容。check 为 true（主机按先后应用备机的修改）时按本机的锁和校验，
   * 不行返回原因，由调用方退回给备机；备机应用主机发来的内容不检查（以主机为准）。撤销、重做记录清空。
   */
  applyRemoteDocument: (
    updater: (document: ProjectDocument) => ProjectDocument,
    options: { check: boolean; reopen?: boolean },
  ) => ProjectUpdateResult;
  /** 当前文档（同步读，不等重新渲染）；主备热备应用完对方内容后马上要读 */
  getCurrentDocument: () => ProjectDocument | null;
  /** 同步读取文档对应的最新修订号，连续的外部请求不能等下一轮 React 渲染。 */
  getCurrentRevision: () => number;
  /** 主备热备：主机保存后，备机把当前内容标成已保存 */
  markDocumentSaved: () => void;
  /** 轴运动中等暂时不许改搭建（跟踪修改、拖拽事务、撤销重做），null 表示不锁 */
  setSetupEditLock: (reason: string | null) => void;
  /** 仅保护已耦合的物体及其所属电机，不锁其他搭建项。 */
  setCoupledObjectIds: (ids: ReadonlySet<number>) => void;
  /** 正在运行的动作（Info|act，actionId 即序列 id）：动作编辑和 AI 不能改动或删掉这些序列 */
  setRunningSequenceIds: (ids: ReadonlySet<number>) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  filteredProjects: ProjectRecord[];
};

export const ProjectContext = createContext<ProjectContextValue | null>(null);

const createConfigurationStateId = (): string => crypto.randomUUID();

/** 进入软件后即存在；全进程只解析一次 */
let cachedCsocketApi: Window["csocketApi"] | null | undefined;

const getCsocketApi = (): Window["csocketApi"] | null => {
  if (cachedCsocketApi !== undefined) return cachedCsocketApi;
  cachedCsocketApi =
    typeof window !== "undefined" && window.csocketApi
      ? window.csocketApi
      : null;
  if (!cachedCsocketApi) {
    alert("csocketApi unavailable; skip CONFIG|Pro|open");
    return null;
  }
  return cachedCsocketApi;
};

const emptyHistory = (): ProjectHistoryState => ({
  past: [],
  future: [],
  activeTransaction: null,
  savedStateId: null,
});

const failUpdate = (reason: string): ProjectUpdateResult => ({
  ok: false,
  changed: false,
  reason,
});

const okUpdate = (changed: boolean): ProjectUpdateResult => ({
  ok: true,
  changed,
});

const failHistory = (reason: string): ProjectHistoryResult => ({
  ok: false,
  changed: false,
  reason,
});

export const RENAME_UNSAVED_REASON = "请先保存当前工程，再改名";

const EDIT_LOCK_TOAST_ID = "project-edit-lock";

/** 被锁挡下时提示一次（同一个 toast 覆盖，不刷屏） */
const notifyEditLock = (reason: string): string => {
  toast.warning(reason, { id: EDIT_LOCK_TOAST_ID });
  return reason;
};

const resolveFolderName = (
  projects: ProjectRecord[],
  idOrFolderName: string,
): string | null => {
  const byFolder = projects.find((p) => p.folderName === idOrFolderName);
  if (byFolder) return byFolder.folderName;
  const byId = projects.find((p) => p.id === idOrFolderName);
  return byId?.folderName ?? null;
};

export const ProjectProvider = ({ children }: { children: ReactNode }) => {
  // 新建工程的作者 = 当前登录用户的显示名
  const authorName = useContext(AuthContext)?.user?.displayName ?? "未登录";
  const authorNameRef = useRef(authorName);
  authorNameRef.current = authorName;
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [currentProject, setCurrentProject] = useState<ProjectRecord | null>(null);
  const [controllerOpen, setControllerOpen] = useState<Promise<CppAckResult> | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isRestoringVersion, setIsRestoringVersion] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [history, setHistory] = useState<ProjectHistoryState>(emptyHistory);
  const [currentConfigurationState, setCurrentConfigurationState] =
    useState<ProjectConfigurationState | null>(null);
  const [documentRevision, setDocumentRevision] = useState<DocumentRevision>({
    value: 0,
    origin: "setup",
  });
  const [draftRevision, setDraftRevision] = useState(0);
  const [pendingRecovery, setPendingRecovery] = useState<PendingRecovery | null>(null);

  const projectsRef = useRef(projects);
  const currentProjectRef = useRef(currentProject);
  const historyRef = useRef(history);
  const currentConfigurationStateRef = useRef(currentConfigurationState);
  const revisionRef = useRef(documentRevision);
  const isSavingRef = useRef(false);
  const isRestoringVersionRef = useRef(false);
  const sessionLoadEpochRef = useRef(0);
  const activeTransactionOriginRef = useRef<
    Extract<DocumentMutationOrigin, "setup" | "project-command">
  >("setup");
  const setupLockRef = useRef<string | null>(null);
  const coupledObjectIdsRef = useRef<ReadonlySet<number>>(new Set());
  const coupledRollbackOwnerRef = useRef<string | null>(null);
  const runningSequenceIdsRef = useRef<ReadonlySet<number>>(new Set());
  const diskRevisionRef = useRef<string | null>(null);
  const draftBridgeRef = useRef<DraftRecoveryBridge | null>(null);
  const restoredDraftsRef = useRef<{ name: string; drafts: SequenceDraftRecovery[] } | null>(null);
  const resolveRecoveryChoice = useRef<((action: RecoveryAction) => void) | null>(null);
  const recoveryInProgress = useRef(false);
  const discardedEditsRef = useRef(false);
  const discardOnSwitchRef = useRef<string | null>(null);

  const notifySequenceDraftChange = useCallback(() => {
    discardedEditsRef.current = false;
    setDraftRevision((revision) => revision + 1);
  }, []);

  const registerSequenceDraftRecovery = useCallback((bridge: DraftRecoveryBridge) => {
    draftBridgeRef.current = bridge;
    const pending = restoredDraftsRef.current;
    if (pending && pending.name === currentProjectRef.current?.folderName) {
      restoredDraftsRef.current = null;
      bridge.restore(pending.drafts);
    }
    return () => {
      if (draftBridgeRef.current === bridge) draftBridgeRef.current = null;
    };
  }, []);

  const captureProjectRecovery = useCallback((allowTracked = false): RecoveryCapture | undefined => {
    const current = currentProjectRef.current;
    const transaction = historyRef.current.activeTransaction;
    if (!current?.document || (transaction && !allowTracked)) return undefined;
    const document = transaction
      ? restoreProjectConfiguration(current.document, transaction.before.snapshot)
      : current.document;
    const pending = restoredDraftsRef.current;
    const drafts = pending?.name === current.folderName
      ? pending.drafts
      : draftBridgeRef.current?.capture() ?? [];
    return { document: toDocumentLike(document), drafts, baseRevision: diskRevisionRef.current };
  }, []);

  const autosave = useProjectAutosave(
    currentProject?.folderName,
    documentRevision.value + draftRevision,
    isSaving || isRestoringVersion || pendingRecovery !== null,
    () => {
      const current = currentProjectRef.current;
      if (!current || isSavingRef.current || isRestoringVersionRef.current || discardedEditsRef.current) return null;
      const capture = captureProjectRecovery(true);
      if (!capture) return null;
      const completed = historyRef.current.activeTransaction?.before ?? currentConfigurationStateRef.current;
      const dirty = completed?.id !== historyRef.current.savedStateId;
      return { name: current.folderName, capture: dirty || capture.drafts.length > 0 ? capture : null };
    },
  );
  const { status: autosaveStatus, reset: resetAutosave, discard: discardAutosave, move: moveAutosave } = autosave;

  const discardProjectRecovery = useCallback(async (onSwitch = false) => {
    const name = currentProjectRef.current?.folderName;
    if (!name) return;
    if (onSwitch) {
      discardOnSwitchRef.current = name;
      return;
    }
    discardedEditsRef.current = true;
    try {
      await discardAutosave(name);
    } catch (error) {
      discardedEditsRef.current = false;
      throw error;
    }
  }, [discardAutosave]);

  const cancelRecoveryDiscardOnSwitch = useCallback(() => {
    discardOnSwitchRef.current = null;
  }, []);

  const setSetupEditLock = useCallback((reason: string | null) => {
    setupLockRef.current = reason;
  }, []);

  const setRunningSequenceIds = useCallback((ids: ReadonlySet<number>) => {
    runningSequenceIdsRef.current = ids;
  }, []);

  const isDirty =
    currentConfigurationState != null &&
    currentConfigurationState.id !== history.savedStateId;

  const isTrackedEditActive = history.activeTransaction != null;
  const historyBusy =
    isTrackedEditActive || isSaving || isRestoringVersion;
  const canUndo = !historyBusy && history.past.length > 0;
  const canRedo = !historyBusy && history.future.length > 0;
  const undoLabel = canUndo ? (history.past.at(-1)?.label ?? null) : null;
  const redoLabel = canRedo ? (history.future[0]?.label ?? null) : null;

  const filteredProjects = useMemo(() => {
    let list = projects;
    const q = searchQuery.trim().toLowerCase();
    if (q) list = list.filter((p) => p.name.toLowerCase().includes(q));
    return list;
  }, [projects, searchQuery]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? filteredProjects[0] ?? null,
    [projects, selectedProjectId, filteredProjects],
  );

  const replaceCurrentDocument = useCallback(
    (
      document: ProjectDocument,
      origin: DocumentMutationOrigin,
      configurationState: ProjectConfigurationState,
      touchModifiedAt: boolean,
    ) => {
      const current = currentProjectRef.current;
      if (!current) return;
      const result = applyDocumentUpdate(
        projectsRef.current,
        current.id,
        () => document,
        { touchModifiedAt },
      );
      if (!result.current) return;
      discardedEditsRef.current = false;
      projectsRef.current = result.projects;
      currentProjectRef.current = result.current;
      currentConfigurationStateRef.current = configurationState;
      revisionRef.current = {
        value: revisionRef.current.value + 1,
        origin,
      };
      setProjects(result.projects);
      setCurrentProject(result.current);
      setCurrentConfigurationState(configurationState);
      setDocumentRevision(revisionRef.current);
    },
    [],
  );

  const setCoupledObjectIds = useCallback((ids: ReadonlySet<number>) => {
    coupledObjectIdsRef.current = ids;
    const active = historyRef.current.activeTransaction;
    const document = currentProjectRef.current?.document;
    if (!active || !document || !changesCoupledSetup(active.before.snapshot.setup, document.setup, ids)) return;
    // 控件变只读后可能不再触发提交事件，需要立即撤回本次预览，不能遗留活动事务。
    coupledRollbackOwnerRef.current = active.owner;
    historyRef.current = { ...historyRef.current, activeTransaction: null };
    activeTransactionOriginRef.current = "setup";
    setHistory(historyRef.current);
    const restored = restoreProjectConfiguration(document, active.before.snapshot);
    replaceCurrentDocument(restored, "coupled-rollback", active.before, false);
    notifyEditLock(COUPLED_SETUP_REASON);
  }, [replaceCurrentDocument]);

  const resetSessionHistory = useCallback(
    (document: ProjectDocument, saved: boolean) => {
      const state = createProjectConfigurationState(
        createConfigurationStateId(),
        document,
      );
      const nextHistory = resetProjectHistory(
        state.id,
        saved ? state.id : null,
      );
      historyRef.current = nextHistory;
      currentConfigurationStateRef.current = state;
      setHistory(nextHistory);
      setCurrentConfigurationState(state);
      return state;
    },
    [],
  );

  const refreshProjects = useCallback(async () => {
    if (!hasProjectAPI()) {
      projectsRef.current = [];
      setProjects([]);
      setError("需在 Electron 中运行以访问本地工程");
      return;
    }
    const api = getProjectAPI();
    const summaries = unwrapResult(await api.list());
    setProjects((prev) => {
      const prevByFolder = new Map(prev.map((p) => [p.folderName, p]));
      const next = summaries.map((summary) => {
        const existing = prevByFolder.get(summary.name);
        return summaryToRecord(
          summary,
          existing?.document,
          existing?.versionHistory ?? [],
        );
      });
      projectsRef.current = next;
      return next;
    });
    setError(null);
  }, []);

  const openOnController = useCallback(async (projectPath: string) => {
    const epoch = sessionLoadEpochRef.current;
    const opening = window.csocketApi.openProject([{ projectPath }]);
    setControllerOpen(opening);
    const ack = await opening;
    if (epoch === sessionLoadEpochRef.current && currentProjectRef.current) setLastOpenProjectAck(ack);
    return ack;
  }, []);

  const openProjectDocument = useCallback(
    async (idOrFolderName: string, recovered?: RecoveryState) => {
      const api = getProjectAPI();
      const folderName =
        resolveFolderName(projectsRef.current, idOrFolderName) ??
        idOrFolderName.trim();
      if (!folderName) return;

      const epoch = ++sessionLoadEpochRef.current;
      // Supersede any in-flight restore so a winning open cannot leave restoring stuck.
      isRestoringVersionRef.current = false;
      setIsRestoringVersion(false);

      const { summary, document: raw } = unwrapResult(
        await api.open({ name: folderName }),
      );
      if (epoch !== sessionLoadEpochRef.current) return;

      const document = hydrateDocument(raw);
      const versionHistory = historyToVersionEntries(
        unwrapResult(await api.listHistory({ name: folderName })),
      );
      if (epoch !== sessionLoadEpochRef.current) return;

      const record = summaryToRecord(summary, document, versionHistory);
      const previous = currentProjectRef.current?.folderName;
      if (previous && discardOnSwitchRef.current === previous) {
        discardOnSwitchRef.current = null;
        if (previous !== folderName || !recovered) {
          discardedEditsRef.current = true;
          try {
            await discardAutosave(previous);
          } catch (error) {
            discardedEditsRef.current = false;
            toast.warning(error instanceof Error ? error.message : "未能清理之前工程的自动存档");
          }
          if (epoch !== sessionLoadEpochRef.current) return;
        }
      }
      const nextProjects = [
        record,
        ...projectsRef.current.filter((p) => p.folderName !== folderName),
      ];
      projectsRef.current = nextProjects;
      currentProjectRef.current = record;
      diskRevisionRef.current = summary.modifiedAt;
      discardedEditsRef.current = false;
      restoredDraftsRef.current = recovered
        ? { name: folderName, drafts: recovered.capture.drafts }
        : null;
      resetAutosave(folderName, recovered?.point.kind === "auto" ? recovered.point : undefined);
      setProjects(nextProjects);
      setCurrentProject(record);
      setSelectedProjectId(record.id);
      resetSessionHistory(document, true);
      // 同工程 id 再 open 必须触发本地投影全量水合；不可用 setup（会被 ProjectStore own-write skip）
      revisionRef.current = {
        value: revisionRef.current.value + 1,
        origin: "version-restore",
      };
      setDocumentRevision(revisionRef.current);
      setStoredCurrentFolderName(folderName);
      setError(null);
      return openOnController(summary.projectPath);
    },
    [discardAutosave, resetAutosave, resetSessionHistory, openOnController],
  );

  const resolveProjectRecovery = useCallback(async (action: RecoveryAction) => {
    const resolve = resolveRecoveryChoice.current;
    if (!resolve) return;
    resolveRecoveryChoice.current = null;
    setPendingRecovery((pending) => pending ? { ...pending, busy: true } : null);
    resolve(action);
  }, []);

  const openProject = useCallback(
    async (idOrFolderName: string) => {
      const api = getProjectAPI().recovery;
      const name = resolveFolderName(projectsRef.current, idOrFolderName) ?? idOrFolderName.trim();
      if (!api || !name || currentProjectRef.current?.folderName === name) {
        return openProjectDocument(idOrFolderName);
      }
      if (recoveryInProgress.current) {
        throw new ProjectIpcError("CANCELLED", "已在打开工程");
      }
      recoveryInProgress.current = true;
      try {
        const latest = await api.latest({ name });
        if (!latest.ok) {
          toast.warning(`未能读取自动存档：${latest.message}`);
          return await openProjectDocument(name);
        }
        const saved = latest.data;
        if (!saved) return await openProjectDocument(name);

        const record = projectsRef.current.find((project) => project.folderName === name);
        const officialReadable = record?.compat !== "invalid" && record?.compat !== "too-new";
        const action = await new Promise<RecoveryAction>((resolve) => {
          resolveRecoveryChoice.current = resolve;
          setPendingRecovery({ point: saved.point, officialReadable });
        });
        if (action === "cancel") throw new ProjectIpcError("CANCELLED", "已取消打开工程");
        if (action === "open") return await openProjectDocument(name);
        const restored = unwrapResult(await api.resume({ name, id: saved.point.id }));
        return await openProjectDocument(name, restored);
      } finally {
        recoveryInProgress.current = false;
        resolveRecoveryChoice.current = null;
        setPendingRecovery(null);
      }
    },
    [openProjectDocument],
  );

  const closeProject = useCallback(async () => {
    if (hasProjectAPI()) {
      try {
        unwrapResult(await getProjectAPI().close());
      } catch {
        // 关闭指针失败不阻塞 UI
      }
    }
    clearStoredCurrentFolderName();
    setLastOpenProjectAck(null);
    setControllerOpen(null);
    resetAutosave();
    diskRevisionRef.current = null;
    restoredDraftsRef.current = null;
    discardOnSwitchRef.current = null;
    currentProjectRef.current = null;
    currentConfigurationStateRef.current = null;
    historyRef.current = emptyHistory();
    setCurrentProject(null);
    setCurrentConfigurationState(null);
    setHistory(emptyHistory());
  }, [resetAutosave]);

  const createProject = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const api = getProjectAPI();
      const summary = unwrapResult(
        await api.create({ name: trimmed, author: authorNameRef.current }),
      );
      await refreshProjects();
      setSelectedProjectId(summary.id);
      setError(null);
      return summary.id;
    },
    [refreshProjects],
  );

  const saveCurrentProject = useCallback(
    async (opts?: { view?: ProjectDocument["view"]; coverPngBase64?: string | null }) => {
      if (historyRef.current.activeTransaction) {
        throw new ProjectIpcError(
          "EDIT_IN_PROGRESS",
          "活动编辑事务进行中，无法保存",
        );
      }
      if (isRestoringVersionRef.current) {
        throw new ProjectIpcError(
          "RESTORE_IN_PROGRESS",
          "正在恢复版本，无法保存",
        );
      }
      const current = currentProjectRef.current;
      const configState = currentConfigurationStateRef.current;
      if (!current?.document || !configState) {
        throw new ProjectIpcError("NO_DOCUMENT", "当前没有可保存的工程文档");
      }
      const capturedStateId = configState.id;
      const capturedDocument: ProjectDocument = {
        ...current.document,
        view: opts?.view ?? current.document.view,
      };
      setIsSaving(true);
      isSavingRef.current = true;
      try {
        const api = getProjectAPI();
        if (current.folderName) {
          unwrapResult(await api.open({ name: current.folderName }));
        }
        const summary = unwrapResult(
          await api.save({
            document: toDocumentLike(capturedDocument),
            coverPngBase64: opts?.coverPngBase64 ?? undefined,
          }),
        );
        diskRevisionRef.current = summary.modifiedAt;
        discardedEditsRef.current = false;

        historyRef.current = {
          ...historyRef.current,
          savedStateId: capturedStateId,
        };
        setHistory(historyRef.current);

        const latest = currentProjectRef.current;
        const latestStateId = currentConfigurationStateRef.current?.id;
        const keepLatest =
          latestStateId != null &&
          latestStateId !== capturedStateId &&
          latest?.document != null;
        const finalDocument = keepLatest
          ? {
              ...latest!.document!,
              view: capturedDocument.view,
            }
          : capturedDocument;
        const next = summaryToRecord(
          summary,
          finalDocument,
          latest?.versionHistory ?? current.versionHistory,
        );
        if (keepLatest) {
          next.deviceCount =
            finalDocument.setup.plcs.length + finalDocument.setup.motors.length;
          next.controlledObjectCount =
            finalDocument.setup.controlledObjects.length;
          next.name = finalDocument.meta.name;
        }

        projectsRef.current = projectsRef.current.map((p) =>
          p.folderName === next.folderName ? next : p,
        );
        currentProjectRef.current = next;
        setProjects(projectsRef.current);
        setCurrentProject(next);
        setError(null);
        const recovery = captureProjectRecovery();
        if (!keepLatest && recovery?.drafts.length === 0) {
          try {
            await discardAutosave(current.folderName);
          } catch (error) {
            toast.warning(error instanceof Error ? error.message : "未能清理旧的自动存档");
          }
        } else {
          notifySequenceDraftChange();
        }
      } finally {
        setIsSaving(false);
        isSavingRef.current = false;
      }
    },
    [captureProjectRecovery, discardAutosave, notifySequenceDraftChange],
  );

  const persistManualJog = useCallback(
    async (jog: ManualJogSettings): Promise<void> => {
      const current = currentProjectRef.current;
      const configState = currentConfigurationStateRef.current;
      if (!current?.document || !configState) {
        throw new ProjectIpcError("NO_DOCUMENT", "当前没有可保存的工程文档");
      }
      const nextJog = normalizeManualJog(jog);
      const currentJog = normalizeManualJog(current.document.setup.manualJog);
      if (areSemanticallyEqual(currentJog, nextJog)) {
        return;
      }
      const nextDoc: ProjectDocument = {
        ...current.document,
        setup: { ...current.document.setup, manualJog: nextJog },
      };
      const validation = validateProjectDocument(nextDoc);
      if (!validation.ok) {
        throw new ProjectIpcError(
          "VALIDATION",
          validation.errors[0] ?? "文档校验失败",
        );
      }
      const nextState = createProjectConfigurationState(
        createConfigurationStateId(),
        nextDoc,
      );
      // 不 pushProjectHistory —— 点动参数不进入撤销栈；也不自动存盘，工程变为未保存
      replaceCurrentDocument(nextDoc, "setup", nextState, true);
    },
    [replaceCurrentDocument],
  );

  const saveProjectAs = useCallback(
    async (newName: string) => {
      if (historyRef.current.activeTransaction) {
        throw new ProjectIpcError(
          "EDIT_IN_PROGRESS",
          "活动编辑事务进行中，无法保存",
        );
      }
      if (isRestoringVersionRef.current) {
        throw new ProjectIpcError(
          "RESTORE_IN_PROGRESS",
          "正在恢复版本，无法保存",
        );
      }
      const trimmed = newName.trim();
      if (!trimmed) {
        throw new ProjectIpcError("INVALID_NAME", "工程名不能为空");
      }
      const api = getProjectAPI();
      const sourceFolder =
        currentProjectRef.current?.folderName ?? selectedProject?.folderName;
      if (!sourceFolder) {
        throw new ProjectIpcError("NO_CURRENT", "请先选择或打开工程");
      }
      const current = currentProjectRef.current;
      if (current?.folderName !== sourceFolder) {
        unwrapResult(await api.open({ name: sourceFolder }));
        if (current?.document) {
          unwrapResult(
            await api.save({ document: toDocumentLike(current.document) }),
          );
        }
      } else if (current?.document) {
        unwrapResult(
          await api.save({ document: toDocumentLike(current.document) }),
        );
      } else {
        unwrapResult(await api.open({ name: sourceFolder }));
      }

      const summary = unwrapResult(await api.saveAs({ newName: trimmed }));
      await refreshProjects();
      await openProject(summary.name);
      setError(null);
    },
    [selectedProject, refreshProjects, openProject],
  );

  const renameProject = useCallback(async (folderName: string, newName: string) => {
    const api = getProjectAPI();
    const params = { name: folderName, newName: newName.trim() };
    if (params.newName === folderName) return;
    const current = currentProjectRef.current;
    if (current?.folderName !== folderName || !current.document) {
      unwrapResult(await api.rename(params));
      await refreshProjects();
      return;
    }

    if (isSavingRef.current || isRestoringVersionRef.current || recoveryInProgress.current) {
      throw new ProjectIpcError("PROJECT_BUSY", "请等当前工程操作完成");
    }
    if (historyRef.current.activeTransaction) {
      throw new ProjectIpcError("EDIT_IN_PROGRESS", "请先完成当前编辑");
    }
    // 改名后 C++ 要按新目录重新打开工程，读到的是盘上的内容
    if (currentConfigurationStateRef.current?.id !== historyRef.current.savedStateId) {
      throw new ProjectIpcError("UNSAVED", RENAME_UNSAVED_REASON);
    }
    if (setupLockRef.current || runningSequenceIdsRef.current.size > 0) {
      throw new ProjectIpcError("PROJECT_BUSY", "请先停止正在运行的动作");
    }
    const { document, versionHistory } = current;
    let projectPath = "";
    isRestoringVersionRef.current = true;
    setIsRestoringVersion(true);
    try {
      await moveAutosave(folderName, async () => {
        const summary = unwrapResult(await api.rename(params));
        projectPath = summary.projectPath;
        const next = summaryToRecord(
          summary,
          { ...document, meta: { ...document.meta, name: summary.name } },
          versionHistory,
        );
        projectsRef.current = projectsRef.current.map((p) => p.folderName === folderName ? next : p);
        currentProjectRef.current = next;
        if (restoredDraftsRef.current?.name === folderName) {
          restoredDraftsRef.current = { ...restoredDraftsRef.current, name: summary.name };
        }
        if (discardOnSwitchRef.current === folderName) discardOnSwitchRef.current = summary.name;
        setStoredCurrentFolderName(summary.name);
        setProjects(projectsRef.current);
        setCurrentProject(next);
        return summary.name;
      });
    } finally {
      isRestoringVersionRef.current = false;
      setIsRestoringVersion(false);
    }
    setError(null);
    void openOnController(projectPath).catch(() => {
      toast.warning("工程已改名，但控制服务没有重新打开它，请再打开一次工程");
    });
  }, [moveAutosave, openOnController, refreshProjects]);

  const deleteProject = useCallback(
    async (folderName: string) => {
      if (currentProjectRef.current?.folderName === folderName) {
        throw new ProjectIpcError("IN_USE", "当前打开的工程不能删除");
      }
      const api = getProjectAPI();
      unwrapResult(await api.delete({ name: folderName }));
      if (currentProjectRef.current?.folderName === folderName) {
        clearStoredCurrentFolderName();
        currentProjectRef.current = null;
        currentConfigurationStateRef.current = null;
        historyRef.current = emptyHistory();
        setCurrentProject(null);
        setCurrentConfigurationState(null);
        setHistory(emptyHistory());
      }
      await refreshProjects();
      setError(null);
    },
    [refreshProjects],
  );

  const importProject = useCallback(
    async (overwrite = false) => {
      const api = getProjectAPI();
      const summary = unwrapResult(await api.import({ overwrite }));
      await refreshProjects();
      setSelectedProjectId(summary.id);
      setError(null);
    },
    [refreshProjects],
  );

  const exportProject = useCallback(
    async (folderName?: string) => {
      const api = getProjectAPI();
      const name =
        folderName ??
        currentProjectRef.current?.folderName ??
        selectedProject?.folderName;
      if (!name) {
        throw new ProjectIpcError("NO_CURRENT", "请先选择要导出的工程");
      }
      const { filePath } = unwrapResult(await api.export({ name }));
      setError(null);
      return filePath;
    },
    [selectedProject?.folderName],
  );

  const refreshHistory = useCallback(
    async (folderName?: string) => {
      const name =
        folderName ??
        selectedProject?.folderName ??
        currentProjectRef.current?.folderName;
      if (!name || !hasProjectAPI()) return;
      const api = getProjectAPI();
      const entries = unwrapResult(await api.listHistory({ name }));
      const versionHistory = historyToVersionEntries(entries);
      setProjects((prev) => {
        const next = prev.map((p) =>
          p.folderName === name ? { ...p, versionHistory } : p,
        );
        projectsRef.current = next;
        return next;
      });
      setCurrentProject((prev) => {
        const next =
          prev?.folderName === name ? { ...prev, versionHistory } : prev;
        currentProjectRef.current = next;
        return next;
      });
    },
    [selectedProject?.folderName],
  );

  const createProjectBackup = useCallback(async (name: string, label?: string) => {
    const api = getProjectAPI().recovery;
    if (!api) throw new ProjectIpcError("NO_API", "当前环境无法创建工程备份");
    if (isSavingRef.current || isRestoringVersionRef.current) {
      throw new ProjectIpcError("PROJECT_BUSY", "请等当前工程操作完成");
    }
    const isCurrent = currentProjectRef.current?.folderName === name;
    const capture = isCurrent ? captureProjectRecovery() : undefined;
    if (isCurrent && !capture) throw new ProjectIpcError("EDIT_IN_PROGRESS", "请先完成当前编辑");
    unwrapResult(await api.backup({ name, label, capture }));
    await refreshHistory(name);
  }, [captureProjectRecovery, refreshHistory]);

  const restoreProjectBackup = useCallback(async (name: string, id: string, asCopy: boolean) => {
    const api = getProjectAPI().recovery;
    if (!api) throw new ProjectIpcError("NO_API", "当前环境无法恢复工程备份");
    if (isSavingRef.current || isRestoringVersionRef.current || recoveryInProgress.current) {
      throw new ProjectIpcError("PROJECT_BUSY", "请等当前工程操作完成");
    }
    const isCurrent = currentProjectRef.current?.folderName === name;
    if (isCurrent && !asCopy && (setupLockRef.current || runningSequenceIdsRef.current.size > 0)) {
      throw new ProjectIpcError("PROJECT_BUSY", "请先停止正在运行的动作");
    }
    const capture = isCurrent && !asCopy ? captureProjectRecovery() : undefined;
    if (isCurrent && !asCopy && !capture) {
      throw new ProjectIpcError("EDIT_IN_PROGRESS", "请先完成当前编辑");
    }
    isRestoringVersionRef.current = true;
    setIsRestoringVersion(true);
    try {
      const restored = unwrapResult(await api.restore({ name, id, asCopy, capture }));
      if (isCurrent && !asCopy) {
        await openProjectDocument(restored.name, restored.state);
      } else {
        await refreshProjects();
        const record = projectsRef.current.find((project) => project.folderName === restored.name);
        if (record) setSelectedProjectId(record.id);
        await refreshHistory(restored.name);
      }
    } finally {
      isRestoringVersionRef.current = false;
      setIsRestoringVersion(false);
    }
  }, [captureProjectRecovery, openProjectDocument, refreshHistory, refreshProjects]);

  const restoreVersion = useCallback(
    async (historyId: string) => {
      const api = getProjectAPI();
      const folderName =
        currentProjectRef.current?.folderName ?? selectedProject?.folderName;
      if (!folderName) {
        throw new ProjectIpcError("NO_CURRENT", "请先打开或选择工程");
      }
      const isCurrent = currentProjectRef.current?.folderName === folderName;
      if (isCurrent && (setupLockRef.current || runningSequenceIdsRef.current.size > 0)) {
        throw new ProjectIpcError("PROJECT_BUSY", "请先停止正在运行的动作");
      }
      const capture = isCurrent ? captureProjectRecovery() : undefined;
      if (isCurrent && !capture) throw new ProjectIpcError("EDIT_IN_PROGRESS", "请先完成当前编辑");
      const unsaved = capture !== undefined && (capture.drafts.length > 0 ||
        currentConfigurationStateRef.current?.id !== historyRef.current.savedStateId);
      const epoch = ++sessionLoadEpochRef.current;
      setIsRestoringVersion(true);
      isRestoringVersionRef.current = true;
      try {
        if (!isCurrent) {
          unwrapResult(await api.open({ name: folderName }));
          if (epoch !== sessionLoadEpochRef.current) return;
        }
        // restoreHistory 只备份盘上的工程，没保存的修改和动作草稿在这里另存一份
        if (unsaved && api.recovery) {
          unwrapResult(await api.recovery.backup({ name: folderName, label: "恢复前备份", capture }));
          if (epoch !== sessionLoadEpochRef.current) return;
        }
        const raw = unwrapResult(await api.restoreHistory({ historyId }));
        if (epoch !== sessionLoadEpochRef.current) return;
        const document = hydrateDocument(raw);
        const versionHistory = historyToVersionEntries(
          unwrapResult(await api.listHistory({ name: folderName })),
        );
        if (epoch !== sessionLoadEpochRef.current) return;
        const prev = currentProjectRef.current;
        const record = prev
          ? { ...prev, document, versionHistory, folderName }
          : summaryToRecord(
              {
                name: folderName,
                id: document.meta.id,
                author: document.meta.author,
                createdAt: document.meta.createdAt,
                modifiedAt: document.meta.modifiedAt,
                status: document.meta.status,
                schemaVersion: document.schemaVersion,
                formatVersion: PROJECT_FORMAT_VERSION,
                compat: "ok",
                sizeBytes: 0,
                hasCover: false,
                coverPath: null,
                coverDataUrl: null,
                projectPath: "",
                deviceCount: document.setup.plcs.length + document.setup.motors.length,
                controlledObjectCount: document.setup.controlledObjects.length,
              },
              document,
              versionHistory,
            );
        projectsRef.current = projectsRef.current.map((p) =>
          p.folderName === folderName ? { ...p, document, versionHistory } : p,
        );
        if (!projectsRef.current.some((p) => p.folderName === folderName)) {
          projectsRef.current = [record, ...projectsRef.current];
        }
        currentProjectRef.current = record;
        diskRevisionRef.current = raw.meta.modifiedAt;
        resetAutosave();
        restoredDraftsRef.current = { name: folderName, drafts: [] };
        setProjects(projectsRef.current);
        setCurrentProject(record);
        const state = resetSessionHistory(document, true);
        currentConfigurationStateRef.current = state;
        revisionRef.current = {
          value: revisionRef.current.value + 1,
          origin: "version-restore",
        };
        setDocumentRevision(revisionRef.current);
        setError(null);
      } finally {
        if (epoch === sessionLoadEpochRef.current) {
          setIsRestoringVersion(false);
          isRestoringVersionRef.current = false;
        }
      }
    },
    [selectedProject?.folderName, captureProjectRecovery, resetSessionHistory, resetAutosave],
  );

  /** 版本过高、读不了的工程打不开：不打开，直接恢复成本软件能读的历史版本，再刷新列表 */
  const restoreUnopenableVersion = useCallback(
    async (folderName: string, historyId: string) => {
      unwrapResult(await getProjectAPI().restoreHistory({ historyId, name: folderName }));
      await refreshProjects();
      await refreshHistory(folderName);
      setError(null);
    },
    [refreshProjects, refreshHistory],
  );

  const runTrackedDocumentUpdate = useCallback(
    (
      label: string,
      updater: (document: ProjectDocument) => ProjectDocument,
      origin: Extract<DocumentMutationOrigin, "setup" | "project-command"> = "setup",
    ): ProjectUpdateResult => {
      if (isRestoringVersionRef.current) {
        return failUpdate("正在恢复版本，无法修改工程配置");
      }
      const current = currentProjectRef.current;
      const configState = currentConfigurationStateRef.current;
      if (!current?.document || !configState) {
        return failUpdate("当前没有可更新的工程文档");
      }

      let nextDoc: ProjectDocument;
      try {
        nextDoc = documentWithRotaryApproaches(updater(current.document));
      } catch (err) {
        return failUpdate(err instanceof Error ? err.message : String(err));
      }

      if (
        nextDoc.meta !== current.document.meta ||
        nextDoc.view !== current.document.view ||
        nextDoc.snapshots !== current.document.snapshots
      ) {
        return failUpdate("tracked updater 只能修改 setup/motion/rules");
      }

      const active = historyRef.current.activeTransaction;
      const setupLock = setupLockRef.current ?? (
        changesCoupledSetup(current.document.setup, nextDoc.setup, coupledObjectIdsRef.current)
          ? COUPLED_SETUP_REASON : null
      );
      if (active) {
        if (origin === "project-command") {
          return failUpdate("活动事务进行中，无法执行 project-command");
        }
        if (setupLock) return failUpdate(notifyEditLock(setupLock));
        activeTransactionOriginRef.current = origin;
        const previewState = createProjectConfigurationState(
          createConfigurationStateId(),
          nextDoc,
        );
        replaceCurrentDocument(nextDoc, origin, previewState, false);
        return okUpdate(true);
      }

      if (
        areSemanticallyEqual(
          configState.snapshot,
          captureProjectConfiguration(nextDoc),
        )
      ) {
        return okUpdate(false);
      }
      // 没有实际改动的（如只改本地选中）照常放行，有改动才拦
      if (setupLock) return failUpdate(notifyEditLock(setupLock));

      const validation = validateProjectDocument(nextDoc);
      if (!validation.ok) {
        return failUpdate(validation.errors[0] ?? "文档校验失败");
      }

      const nextState = createProjectConfigurationState(
        createConfigurationStateId(),
        nextDoc,
      );
      const nextHistory = pushProjectHistory(
        historyRef.current,
        configState,
        label,
        Date.now(),
      );
      historyRef.current = nextHistory;
      setHistory(nextHistory);
      replaceCurrentDocument(nextDoc, origin, nextState, true);
      return okUpdate(true);
    },
    [replaceCurrentDocument],
  );

  const beginTrackedEdit = useCallback((owner: string, label: string): boolean => {
    if (isRestoringVersionRef.current) {
      return false;
    }
    if (!currentProjectRef.current?.document || !currentConfigurationStateRef.current) {
      return false;
    }
    if (historyRef.current.activeTransaction) {
      return false;
    }
    const setupLock = setupLockRef.current;
    if (setupLock) {
      notifyEditLock(setupLock);
      return false;
    }
    coupledRollbackOwnerRef.current = null;
    activeTransactionOriginRef.current = "setup";
    const nextHistory: ProjectHistoryState = {
      ...historyRef.current,
      activeTransaction: {
        owner,
        label,
        before: currentConfigurationStateRef.current,
      },
    };
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    return true;
  }, []);

  const commitTrackedEdit = useCallback(
    (owner: string): ProjectUpdateResult => {
      const active = historyRef.current.activeTransaction;
      if (!active) {
        if (coupledRollbackOwnerRef.current === owner) {
          coupledRollbackOwnerRef.current = null;
          return failUpdate(COUPLED_SETUP_REASON);
        }
        return failUpdate("没有活动的编辑事务");
      }
      if (active.owner !== owner) {
        if (import.meta.env.DEV) {
          console.warn("commitTrackedEdit: owner mismatch", owner, active.owner);
        }
        return failUpdate("事务 owner 不匹配");
      }
      const current = currentProjectRef.current;
      const configState = currentConfigurationStateRef.current;
      if (!current?.document || !configState) {
        return failUpdate("当前没有可更新的工程文档");
      }

      const presentSnapshot = captureProjectConfiguration(current.document);
      if (areSemanticallyEqual(active.before.snapshot, presentSnapshot)) {
        const restored = restoreProjectConfiguration(
          current.document,
          active.before.snapshot,
        );
        historyRef.current = {
          ...historyRef.current,
          activeTransaction: null,
        };
        activeTransactionOriginRef.current = "setup";
        setHistory(historyRef.current);
        replaceCurrentDocument(restored, "history", active.before, false);
        return okUpdate(false);
      }

      // 拖拽途中被锁（如轴开始运动）也按校验失败撤回这次修改
      const coupled = changesCoupledSetup(active.before.snapshot.setup, presentSnapshot.setup, coupledObjectIdsRef.current);
      const setupLock = setupLockRef.current ?? (coupled ? COUPLED_SETUP_REASON : null);
      const validation = validateProjectDocument(current.document);
      const rejection = setupLock
        ? notifyEditLock(setupLock)
        : validation.ok
          ? null
          : (validation.errors[0] ?? "文档校验失败");
      if (rejection !== null) {
        const restored = restoreProjectConfiguration(
          current.document,
          active.before.snapshot,
        );
        historyRef.current = {
          ...historyRef.current,
          activeTransaction: null,
        };
        activeTransactionOriginRef.current = "setup";
        setHistory(historyRef.current);
        replaceCurrentDocument(restored, coupled ? "coupled-rollback" : "history", active.before, false);
        return failUpdate(rejection);
      }

      const commitOrigin = activeTransactionOriginRef.current;
      const nextHistory = pushProjectHistory(
        {
          ...historyRef.current,
          activeTransaction: null,
        },
        active.before,
        active.label,
        Date.now(),
      );
      historyRef.current = nextHistory;
      activeTransactionOriginRef.current = "setup";
      setHistory(nextHistory);
      replaceCurrentDocument(current.document, commitOrigin, configState, true);
      return okUpdate(true);
    },
    [replaceCurrentDocument],
  );

  const cancelTrackedEdit = useCallback(
    (owner: string): ProjectUpdateResult => {
      const active = historyRef.current.activeTransaction;
      if (!active) {
        return failUpdate("没有活动的编辑事务");
      }
      if (active.owner !== owner) {
        if (import.meta.env.DEV) {
          console.warn("cancelTrackedEdit: owner mismatch", owner, active.owner);
        }
        return failUpdate("事务 owner 不匹配");
      }
      const current = currentProjectRef.current;
      if (!current?.document) {
        return failUpdate("当前没有可更新的工程文档");
      }
      const restored = restoreProjectConfiguration(
        current.document,
        active.before.snapshot,
      );
      historyRef.current = {
        ...historyRef.current,
        activeTransaction: null,
      };
      activeTransactionOriginRef.current = "setup";
      setHistory(historyRef.current);
      const changed = !areSemanticallyEqual(
        captureProjectConfiguration(current.document),
        active.before.snapshot,
      );
      replaceCurrentDocument(restored, "history", active.before, false);
      return okUpdate(changed);
    },
    [replaceCurrentDocument],
  );

  const undoProjectConfiguration = useCallback((): ProjectHistoryResult => {
    if (historyRef.current.activeTransaction) {
      return failHistory("活动事务进行中，请先提交或取消编辑");
    }
    if (isSavingRef.current || isRestoringVersionRef.current) {
      return failHistory("正在保存或恢复版本，无法撤销");
    }
    if (setupLockRef.current) {
      return failHistory(notifyEditLock(setupLockRef.current));
    }
    const current = currentProjectRef.current;
    const configState = currentConfigurationStateRef.current;
    if (!current?.document || !configState) {
      return failHistory("当前没有可更新的工程文档");
    }
    const transition = undoProjectHistory(
      historyRef.current,
      configState,
      Date.now(),
    );
    if (!transition) {
      return { ok: true, changed: false };
    }
    if (changesCoupledSetup(current.document.setup, transition.current.snapshot.setup, coupledObjectIdsRef.current)) {
      return failHistory(notifyEditLock(COUPLED_SETUP_REASON));
    }
    const restored = restoreProjectConfiguration(
      current.document,
      transition.current.snapshot,
    );
    historyRef.current = transition.history;
    setHistory(transition.history);
    replaceCurrentDocument(restored, "history", transition.current, false);
    return { ok: true, changed: true, label: transition.label };
  }, [replaceCurrentDocument]);

  const redoProjectConfiguration = useCallback((): ProjectHistoryResult => {
    if (historyRef.current.activeTransaction) {
      return failHistory("活动事务进行中，请先提交或取消编辑");
    }
    if (isSavingRef.current || isRestoringVersionRef.current) {
      return failHistory("正在保存或恢复版本，无法重做");
    }
    if (setupLockRef.current) {
      return failHistory(notifyEditLock(setupLockRef.current));
    }
    const current = currentProjectRef.current;
    const configState = currentConfigurationStateRef.current;
    if (!current?.document || !configState) {
      return failHistory("当前没有可更新的工程文档");
    }
    const transition = redoProjectHistory(
      historyRef.current,
      configState,
      Date.now(),
    );
    if (!transition) {
      return { ok: true, changed: false };
    }
    if (changesCoupledSetup(current.document.setup, transition.current.snapshot.setup, coupledObjectIdsRef.current)) {
      return failHistory(notifyEditLock(COUPLED_SETUP_REASON));
    }
    const restored = restoreProjectConfiguration(
      current.document,
      transition.current.snapshot,
    );
    historyRef.current = transition.history;
    setHistory(transition.history);
    replaceCurrentDocument(restored, "history", transition.current, false);
    return { ok: true, changed: true, label: transition.label };
  }, [replaceCurrentDocument]);

  const applyRemoteDocument = useCallback(
    (
      updater: (document: ProjectDocument) => ProjectDocument,
      options: { check: boolean; reopen?: boolean },
    ): ProjectUpdateResult => {
      if (isRestoringVersionRef.current) {
        return failUpdate("正在恢复版本，稍后再同步");
      }
      if (historyRef.current.activeTransaction) {
        return failUpdate("本机正在编辑，稍后再同步");
      }
      const current = currentProjectRef.current;
      if (!current?.document) {
        return failUpdate("当前没有可更新的工程文档");
      }
      let nextDoc: ProjectDocument;
      try {
        nextDoc = documentWithRotaryApproaches(updater(current.document));
      } catch (err) {
        return failUpdate(err instanceof Error ? err.message : String(err));
      }
      if (nextDoc === current.document) {
        return okUpdate(false);
      }
      if (options.check) {
        // 主机按先后应用备机的修改：和本机操作一样受锁和校验约束，不行就退回（不在本机弹提示）
        if (nextDoc.setup !== current.document.setup && setupLockRef.current) {
          return failUpdate(setupLockRef.current);
        }
        if (changesCoupledSetup(current.document.setup, nextDoc.setup, coupledObjectIdsRef.current)) {
          return failUpdate(COUPLED_SETUP_REASON);
        }
        const runningBlock = runningSequenceEditBlock(
          current.document.motion.actionSequences,
          nextDoc.motion.actionSequences,
          runningSequenceIdsRef.current,
        );
        if (runningBlock) return failUpdate(runningBlock);
        const validation = validateProjectDocument(nextDoc);
        if (!validation.ok) {
          return failUpdate(validation.errors[0] ?? "文档校验失败");
        }
      }
      const nextState = createProjectConfigurationState(
        createConfigurationStateId(),
        nextDoc,
      );
      // 撤销不能把对方的修改撤掉：收到对方的内容后撤销、重做记录清空（方案 5.8）
      const nextHistory = resetProjectHistory(
        nextState.id,
        historyRef.current.savedStateId,
      );
      historyRef.current = nextHistory;
      setHistory(nextHistory);
      // reopen：整份换成主机的，之后由 C++ 重新打开工程重建设备表，不按差异下发（方案 4.4）
      replaceCurrentDocument(nextDoc, options.reopen ? "version-restore" : "remote", nextState, false);
      return okUpdate(true);
    },
    [replaceCurrentDocument],
  );

  const getCurrentDocument = useCallback(
    (): ProjectDocument | null => currentProjectRef.current?.document ?? null,
    [],
  );
  const getCurrentRevision = useCallback(() => revisionRef.current.value, []);

  const markDocumentSaved = useCallback(() => {
    const state = currentConfigurationStateRef.current;
    if (!state || historyRef.current.savedStateId === state.id) return;
    const nextHistory = { ...historyRef.current, savedStateId: state.id };
    historyRef.current = nextHistory;
    setHistory(nextHistory);
  }, []);

  const updateCurrentDocument = useCallback(
    (
      updater: (document: ProjectDocument) => ProjectDocument,
      origin: Extract<DocumentMutationOrigin, "motion" | "program" | "ai"> = "motion",
    ): ProjectUpdateResult => {
      if (isRestoringVersionRef.current) {
        return failUpdate("正在恢复版本，无法修改工程配置");
      }
      if (historyRef.current.activeTransaction) {
        return failUpdate("活动事务进行中，无法执行非跟踪更新");
      }
      const current = currentProjectRef.current;
      const configState = currentConfigurationStateRef.current;
      if (!current?.document || !configState) {
        if (import.meta.env.DEV) {
          console.warn("updateCurrentDocument: no current project");
        }
        return failUpdate("当前没有可更新的工程文档");
      }

      let nextDoc: ProjectDocument;
      try {
        nextDoc = documentWithRotaryApproaches(updater(current.document));
      } catch (err) {
        return failUpdate(err instanceof Error ? err.message : String(err));
      }

      if (nextDoc === current.document) {
        return okUpdate(false);
      }
      if (
        nextDoc.meta !== current.document.meta ||
        nextDoc.view !== current.document.view ||
        nextDoc.snapshots !== current.document.snapshots ||
        nextDoc.setup !== current.document.setup ||
        nextDoc.rules !== current.document.rules
      ) {
        return failUpdate("updateCurrentDocument 只能修改 motion");
      }
      if (nextDoc.motion === current.document.motion) {
        return okUpdate(false);
      }
      // AI 无法确认是否丢弃草稿，连带刷新的引用也必须检查。
      if (origin === "ai") {
        const pending = restoredDraftsRef.current;
        const drafts = pending?.name === current.folderName ? pending.drafts : draftBridgeRef.current?.capture() ?? [];
        if (drafts.length) {
          const nextById = new Map(nextDoc.motion.actionSequences.map(item => [item.id, item]));
          const draftIds = new Set(drafts.map(draft => draft.sequenceId));
          const blocked = current.document.motion.actionSequences.find(
            item => draftIds.has(item.id) && nextById.get(item.id) !== item,
          );
          if (blocked) return failUpdate(`动作序列「${blocked.name}」有未保存草稿，请先保存或放弃草稿`);
        }
      }
      // 正在运行的动作不能改；控制页的节目操作（program）不受影响
      const runningBlock =
        origin === "program"
          ? null
          : runningSequenceEditBlock(
              current.document.motion.actionSequences,
              nextDoc.motion.actionSequences,
              runningSequenceIdsRef.current,
            );
      if (runningBlock) {
        return failUpdate(notifyEditLock(runningBlock));
      }

      const validation = validateProjectDocument(nextDoc);
      if (!validation.ok) {
        return failUpdate(validation.errors[0] ?? "文档校验失败");
      }

      const nextState = createProjectConfigurationState(
        createConfigurationStateId(),
        nextDoc,
      );
      const nextHistory = resetProjectHistory(
        nextState.id,
        historyRef.current.savedStateId,
      );
      historyRef.current = nextHistory;
      setHistory(nextHistory);
      replaceCurrentDocument(nextDoc, origin, nextState, true);
      return okUpdate(true);
    },
    [replaceCurrentDocument],
  );

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      setLoading(true);
      try {
        if (!hasProjectAPI()) {
          if (!cancelled) {
            projectsRef.current = [];
            setProjects([]);
            setError("需在 Electron 中运行以访问本地工程");
          }
          return;
        }
        await refreshProjects();
        void preloadMotorModelConfigs();
        const stored = getStoredCurrentFolderName();
        if (stored && !cancelled) {
          try {
            await openProject(stored);
          } catch (err) {
            clearStoredCurrentFolderName();
            if (!cancelled && !(err instanceof ProjectIpcError && err.code === "CANCELLED")) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          projectsRef.current = [];
          setProjects([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
    // 仅启动时加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(
    () => ({
      projects,
      currentProject,
      selectedProjectId,
      setSelectedProjectId,
      selectedProject,
      isDirty,
      isSaving,
      loading,
      error,
      refreshProjects,
      openProject,
      controllerOpen,
      openOnController,
      closeProject,
      createProject,
      saveCurrentProject,
      saveProjectAs,
      renameProject,
      deleteProject,
      importProject,
      exportProject,
      refreshHistory,
      restoreVersion,
      restoreUnopenableVersion,
      createProjectBackup,
      restoreProjectBackup,
      pendingRecovery,
      resolveProjectRecovery,
      autosaveStatus,
      discardProjectRecovery,
      cancelRecoveryDiscardOnSwitch,
      registerSequenceDraftRecovery,
      notifySequenceDraftChange,
      currentConfigurationStateId: currentConfigurationState?.id ?? null,
      documentRevision,
      canUndo,
      canRedo,
      isTrackedEditActive,
      undoLabel,
      redoLabel,
      runTrackedDocumentUpdate,
      persistManualJog,
      beginTrackedEdit,
      commitTrackedEdit,
      cancelTrackedEdit,
      undoProjectConfiguration,
      redoProjectConfiguration,
      updateCurrentDocument,
      applyRemoteDocument,
      getCurrentDocument,
      getCurrentRevision,
      markDocumentSaved,
      setSetupEditLock,
      setCoupledObjectIds,
      setRunningSequenceIds,
      searchQuery,
      setSearchQuery,
      filteredProjects,
    }),
    [
      projects,
      currentProject,
      selectedProjectId,
      selectedProject,
      isDirty,
      isSaving,
      loading,
      error,
      refreshProjects,
      openProject,
      controllerOpen,
      openOnController,
      closeProject,
      createProject,
      saveCurrentProject,
      saveProjectAs,
      renameProject,
      deleteProject,
      importProject,
      exportProject,
      refreshHistory,
      restoreVersion,
      restoreUnopenableVersion,
      createProjectBackup,
      restoreProjectBackup,
      pendingRecovery,
      resolveProjectRecovery,
      autosaveStatus,
      discardProjectRecovery,
      cancelRecoveryDiscardOnSwitch,
      registerSequenceDraftRecovery,
      notifySequenceDraftChange,
      currentConfigurationState?.id,
      documentRevision,
      canUndo,
      canRedo,
      isTrackedEditActive,
      undoLabel,
      redoLabel,
      runTrackedDocumentUpdate,
      persistManualJog,
      beginTrackedEdit,
      commitTrackedEdit,
      cancelTrackedEdit,
      undoProjectConfiguration,
      redoProjectConfiguration,
      updateCurrentDocument,
      applyRemoteDocument,
      getCurrentDocument,
      getCurrentRevision,
      markDocumentSaved,
      setSetupEditLock,
      setCoupledObjectIds,
      setRunningSequenceIds,
      searchQuery,
      filteredProjects,
    ],
  );

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
};
