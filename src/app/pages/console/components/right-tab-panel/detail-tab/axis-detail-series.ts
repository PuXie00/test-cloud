import { AXIS_INFO_STALE_MS } from "@shared/csocket/axis-info";
import {
  AXIS_DETAIL_ACK_TIMEOUT_MS,
  AXIS_DETAIL_POLL_INTERVAL_MS,
  type AxisDetailFrame,
} from "@shared/csocket/axis-detail";

export const AXIS_DETAIL_WINDOW_MS = 30_000;

export type AxisDetailSample = {
  at: number;
  source: AxisDetailFrame["source"];
  values: Readonly<Record<string, number>>;
  reset?: boolean;
};

export const axisDetailFreshnessMs = (source: AxisDetailSample["source"], axisCount: number) =>
  source === "base" ? AXIS_INFO_STALE_MS : Math.max(
    AXIS_INFO_STALE_MS,
    (axisCount + 1) * (AXIS_DETAIL_ACK_TIMEOUT_MS + AXIS_DETAIL_POLL_INTERVAL_MS),
  );

/** Keep the raw receive times, including unchanged values. Publish snapshots at the UI refresh rate. */
export class AxisDetailSeries {
  private readonly byId = new Map<number, AxisDetailSample[]>();

  select(ids: readonly number[]) {
    const wanted = new Set(ids);
    for (const id of this.byId.keys()) {
      if (!wanted.has(id)) this.byId.delete(id);
    }
    for (const id of wanted) {
      if (!this.byId.has(id)) this.byId.set(id, []);
    }
  }

  ingest({ receivedAt: at, source, data }: AxisDetailFrame) {
    if (data.length === 0) {
      for (const samples of this.byId.values()) {
        if (samples.length) this.insert(samples, { at, source, values: {}, reset: true });
      }
      return;
    }
    for (const { deviceId, ...values } of data) {
      const samples = this.byId.get(deviceId);
      if (samples) this.insert(samples, { at, source, values });
    }
  }

  private insert(samples: AxisDetailSample[], sample: AxisDetailSample) {
    // An ACK can be held briefly while an independent diagnostic report is pending.
    let index = samples.length;
    while (index > 0 && samples[index - 1].at > sample.at) index--;
    samples.splice(index, 0, sample);
  }

  snapshot(now: number): ReadonlyMap<number, readonly AxisDetailSample[]> {
    const snapshot = new Map<number, AxisDetailSample[]>();
    const cutoff = now - AXIS_DETAIL_WINDOW_MS;
    for (const [id, samples] of this.byId) {
      let expired = 0;
      while (expired < samples.length && samples[expired].at < cutoff) expired++;
      if (expired) samples.splice(0, expired);
      snapshot.set(id, samples.slice());
    }
    return snapshot;
  }
}
