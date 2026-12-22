import { useCallback, useEffect, useRef, useState } from "react";
import type { RecoveryCapture, RecoveryPoint } from "@shared/project/recovery";
import { getProjectAPI, hasProjectAPI, unwrapResult } from "./project-ipc";

const IDLE_DELAY = 3_000;
const MAX_DELAY = 30_000;

export type ProjectAutosaveStatus = {
  state: "idle" | "saving" | "saved" | "error";
  savedAt?: string;
  error?: string;
};

type Request = { name: string; capture: RecoveryCapture | null };

/** A single queue keeps an older write from completing after a save or discard. */
export const useProjectAutosave = (
  projectName: string | undefined,
  revision: number,
  blocked: boolean,
  getRequest: () => Request | null,
) => {
  const [status, setStatus] = useState<ProjectAutosaveStatus>({ state: "idle" });
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pendingSince = useRef<number | null>(null);
  const session = useRef(0);
  const capturedRevision = useRef<number | null>(null);
  const storedProject = useRef<string | null>(null);
  const requestRef = useRef(getRequest);
  requestRef.current = getRequest;

  const reset = useCallback((name?: string, point?: RecoveryPoint) => {
    session.current += 1;
    pendingSince.current = null;
    capturedRevision.current = null;
    storedProject.current = point ? name ?? null : null;
    setStatus(point ? { state: "saved", savedAt: point.createdAt } : { state: "idle" });
  }, []);

  const discard = useCallback((name: string) => {
    const api = hasProjectAPI() ? getProjectAPI().recovery : undefined;
    if (!api) return Promise.resolve();
    const generation = session.current;
    const task = queue.current.then(async () => {
      unwrapResult(await api.discard({ name }));
      if (session.current === generation) {
        storedProject.current = null;
        setStatus({ state: "idle" });
      }
    });
    queue.current = task.catch(() => {});
    return task;
  }, []);

  /** 工程改名排进同一队列：等正在写的存档完成再改，之后的存档归到新名字下 */
  const move = useCallback((from: string, rename: () => Promise<string>) => {
    const task = queue.current.then(async () => {
      const name = await rename();
      if (storedProject.current === from) storedProject.current = name;
    });
    queue.current = task.catch(() => {});
    return task;
  }, []);

  useEffect(() => {
    const api = hasProjectAPI() ? getProjectAPI().recovery : undefined;
    if (!api || !projectName || capturedRevision.current === revision) return;
    pendingSince.current ??= Date.now();
    if (blocked) return;
    const generation = session.current;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const run = () => {
      const task = queue.current.then(async () => {
        if (!active || generation !== session.current) return;
        const request = requestRef.current();
        if (!request || request.name !== projectName) return;
        try {
          if (request.capture) {
            setStatus((previous) => ({ state: "saving", savedAt: previous.savedAt }));
            const point = unwrapResult(await api.write({ name: request.name, capture: request.capture }));
            if (generation !== session.current) return;
            storedProject.current = request.name;
            setStatus({ state: "saved", savedAt: point.createdAt });
          } else if (storedProject.current === request.name) {
            unwrapResult(await api.discard({ name: request.name }));
            if (generation !== session.current) return;
            storedProject.current = null;
            setStatus({ state: "idle" });
          }
          if (active) capturedRevision.current = revision;
          pendingSince.current = active ? null : Date.now();
        } catch (error) {
          if (generation !== session.current) return;
          setStatus((previous) => ({
            state: "error",
            savedAt: previous.savedAt,
            error: error instanceof Error ? error.message : String(error),
          }));
          pendingSince.current = Date.now();
          if (active) timer = setTimeout(run, MAX_DELAY);
        }
      });
      queue.current = task.catch(() => {});
    };
    timer = setTimeout(run, Math.max(0, Math.min(IDLE_DELAY, pendingSince.current + MAX_DELAY - Date.now())));
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [blocked, projectName, revision]);

  return { status, reset, discard, move };
};
