import { useEffect, useLayoutEffect, useRef } from "react";
import type { AiWriteRequest, AiWriteResult } from "@shared/ai-bridge/types";
import { usePermissions } from "@/app/auth/permissions";
import { useProject } from "@/app/project/use-project";
import { planAiTemplateMutation, queryAiTemplates } from "./ai-action-templates";

type ConsoleGuard = {
  show: boolean;
  occupied: (id: number) => boolean;
};

// 写入端口在应用级挂载，控制页的推子和任务卡只在控制台挂载期间可用。
let consoleGuard: ConsoleGuard | null = null;
export const useAiConsoleGuard = (guard: ConsoleGuard): void => {
  useLayoutEffect(() => {
    consoleGuard = guard;
    return () => {
      if (consoleGuard === guard) consoleGuard = null;
    };
  }, [guard]);
};

/** 查询直接读取当前工程，写入在一次同步更新中检查版本、规划整批变更并提交。 */
export const useAiWriteHandler = (): void => {
  const { getCurrentDocument, getCurrentRevision, updateCurrentDocument } = useProject();
  const canEdit = usePermissions().can("action.edit");
  const latestRef = useRef({ getCurrentDocument, getCurrentRevision, updateCurrentDocument, canEdit });
  latestRef.current = { getCurrentDocument, getCurrentRevision, updateCurrentDocument, canEdit };

  useEffect(() => {
    const handle = (request: AiWriteRequest): AiWriteResult => {
      const { getCurrentDocument: read, getCurrentRevision: revision, updateCurrentDocument: update, canEdit: allowed } = latestRef.current;
      const noProject = { ok: false, code: "NO_PROJECT", message: "没有打开的工程" } as const;
      if (request?.kind === "query-templates") {
        const document = read();
        return document ? queryAiTemplates(document, request.ids) : noProject;
      }
      if (request?.kind !== "create-templates" && request?.kind !== "update-templates" && request?.kind !== "delete-templates") {
        return { ok: false, code: "INVALID_SEQUENCE", message: "未知的动作序列操作" };
      }
      if (!allowed) {
        return { ok: false, code: "FORBIDDEN", message: "当前登录用户没有「编辑动作序列」权限" };
      }
      const guard = consoleGuard;
      if (guard?.show) return { ok: false, code: "SHOW_MODE", message: "演出模式下不能修改动作序列" };
      if (!read()) return noProject;
      let result = null as AiWriteResult | null;
      const outcome = update(document => {
        if ((request.projectId !== undefined && request.projectId !== document.meta.id) ||
            (request.revision !== undefined && request.revision !== revision())) {
          result = { ok: false, code: "VERSION_CONFLICT", message: "工程或版本已变化，请重新读取当前工程" };
          return document;
        }
        const plan = planAiTemplateMutation(document, request);
        result = plan.result;
        if (!plan.document) return document;
        if (guard) {
          const next = new Map(plan.document.motion.actionSequences.map(item => [item.id, item]));
          const blocked = document.motion.actionSequences.find(item => next.get(item.id) !== item && guard.occupied(item.id));
          if (blocked) {
            result = { ok: false, code: "BUSY", message: `动作序列「${blocked.name}」已被准备或运行任务占用` };
            return document;
          }
        }
        return plan.document;
      }, "ai");
      if (!outcome.ok || !result) {
        return { ok: false, code: "BUSY", message: outcome.ok ? "工程暂不可修改" : outcome.reason };
      }
      if (outcome.changed && result.ok && result.kind !== "query-templates") {
        return { ...result, committedRevision: revision() };
      }
      return result;
    };
    return window.aiBridgeApi?.onWriteRequest(handle);
  }, []);
};
