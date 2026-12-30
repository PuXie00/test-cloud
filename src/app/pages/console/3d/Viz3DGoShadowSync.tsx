import { useEffect } from "react";
import { useGoReady } from "../hooks/go-ready-provider";
import { useManualGoDraftTargets } from "./manual-go-draft";
import { useViz3DReadyVersion } from "./use-viz3d-ready-version";
import { useViz3DContext } from "./Viz3DProvider";

export const Viz3DGoShadowSync = () => {
  const engine = useViz3DContext();
  const readyVersion = useViz3DReadyVersion(engine);
  const { state } = useGoReady();
  const draft = useManualGoDraftTargets(engine);

  useEffect(() => {
    if (state.phase === "idle" && draft.size === 0) {
      engine.clearGoShadows();
      return;
    }
    const targets = new Map(state.entries.map(({ objectId, target }) => [objectId, target]));
    for (const [objectId, { target }] of draft) targets.set(objectId, target);
    engine.setGoShadows([...targets].map(([objectId, target]) => ({
      objectId: engine.resolveObjectId(objectId) ?? objectId,
      target,
    })));
  }, [engine, readyVersion, state.phase, state.entries, draft]);

  useEffect(() => () => engine.clearGoShadows(), [engine]);

  return null;
};
