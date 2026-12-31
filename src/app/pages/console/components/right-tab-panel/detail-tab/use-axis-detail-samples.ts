import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AXIS_DETAIL_POLL_INTERVAL_MS } from "@shared/csocket/axis-detail";
import { getCachedCatalog, loadDeviceCatalog } from "../../../hooks/motor-config";
import { useOfflineDeviceIds, useTelemetryListening } from "../../../hooks/plc-runtime-provider";
import { getLastOpenProjectAck, subscribeLastOpenProjectAck } from "../../../hooks/project-verify";
import { AxisDetailSeries } from "./axis-detail-series";

type AxisModel = { id: number; productModel: string };
const refreshMs = 200;
// An IPC request can outlive the tab or project that sent it.
let diagnosticsInFlight = false;

export function useAxisDetailSamples(axes: readonly AxisModel[]) {
  const listening = useTelemetryListening();
  const offline = useOfflineDeviceIds();
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const [catalog, setCatalog] = useState(getCachedCatalog);
  // Reopening the same project also resets the main process subscriptions.
  const openAck = useSyncExternalStore(subscribeLastOpenProjectAck, getLastOpenProjectAck);
  const series = useMemo(() => new AxisDetailSeries(), [openAck]);
  const [view, setView] = useState(() => ({ now: Date.now(), samples: series.snapshot(Date.now()) }));
  const ids = useMemo(() => axes.map(axis => axis.id), [axes]);
  const diagnosticIds = useMemo(() => {
    const models = new Set(catalog?.motors.filter(motor => motor.supportsAxisDiagnostics).map(motor => motor.id));
    return axes.filter(axis => models.has(axis.productModel)).map(axis => axis.id);
  }, [axes, catalog]);
  const supportedIds = useMemo(() => catalog ? new Set(diagnosticIds) : undefined, [catalog, diagnosticIds]);

  useEffect(() => {
    if (catalog) return;
    let active = true;
    void loadDeviceCatalog().then(result => {
      if (active && result) setCatalog(result);
    }).catch(error => console.warn("[axis-detail] 读取设备型号失败", error));
    return () => { active = false; };
  }, [catalog]);

  const watching = ids.length > 0;
  const active = listening && watching;
  useEffect(() => {
    const api = window.csocketApi;
    if (!active || !api?.onAxisDetailFrame || !api.setAxisDetailSelection) return;
    const off = api.onAxisDetailFrame(frame => {
      if (frame.source !== "base") return;
      // 空帧表示全场清空，去掉离线主控的电机后变空的不算
      const data = frame.data.filter(axis => !offlineRef.current.has(axis.deviceId));
      if (data.length || !frame.data.length) series.ingest({ ...frame, data });
    });
    return () => {
      off();
      void api.setAxisDetailSelection([]).catch(error => console.warn("[axis-detail] 取消采集失败", error));
    };
  }, [active, series]);

  useEffect(() => {
    if (!listening) {
      const receivedAt = Date.now();
      series.ingest({ source: "base", receivedAt, data: [] });
      series.ingest({ source: "diagnostic", receivedAt, data: [] });
    }
  }, [listening, series]);

  // 所在主控不能用了：曲线到此断开
  useEffect(() => {
    const now = Date.now();
    series.interrupt(offline, "base", now);
    series.interrupt(offline, "diagnostic", now);
  }, [offline, series]);

  useEffect(() => {
    series.select(ids);
    const now = Date.now();
    setView({ now, samples: series.snapshot(now) });
    const api = window.csocketApi;
    if (active && typeof api?.setAxisDetailSelection === "function") {
      void api.setAxisDetailSelection(ids).catch(error => console.warn("[axis-detail] 订阅采集失败", error));
    }
  }, [active, ids, series]);

  useLayoutEffect(() => {
    const api = window.csocketApi;
    if (!active || !diagnosticIds.length || !api?.readAxisDiagnosticsPolling) return;
    let current = true;
    const requested = new Set(diagnosticIds);
    const timer = window.setInterval(async () => {
      if (diagnosticsInFlight) return;
      // 整批只有一个应答，带上离线主控的电机会让别的也读不到
      const items = diagnosticIds.filter(id => !offlineRef.current.has(id)).map(deviceId => ({ deviceId }));
      if (items.length === 0) return;
      diagnosticsInFlight = true;
      try {
        const ack = await api.readAxisDiagnosticsPolling(items);
        if (!current || !ack.success || !Array.isArray(ack.data)) return;
        const data = ack.data.filter(axis => requested.has(axis.deviceId) && !offlineRef.current.has(axis.deviceId));
        if (data.length) series.ingest({ source: "diagnostic", receivedAt: Date.now(), data });
      } catch {
        // A missed batch leaves prior samples to expire individually. Retry at the next tick.
      } finally {
        diagnosticsInFlight = false;
      }
    }, AXIS_DETAIL_POLL_INTERVAL_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [active, diagnosticIds, series]);

  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setView({ now, samples: series.snapshot(now) });
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [watching, series]);

  return { ...view, diagnosticIds: supportedIds };
}
