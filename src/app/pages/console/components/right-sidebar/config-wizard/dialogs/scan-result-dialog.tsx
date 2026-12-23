import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { NumericInput } from "@/app/components/ics/numeric-input";
import { Checkbox } from "@/app/components/ui/checkbox";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/app/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/app/components/ui/radio-group";
import { COUPLED_SETUP_REASON } from "@/app/project/coupled-setup-lock";
import { useProject } from "@/app/project/use-project";
import { useSetupEditState } from "@/app/pages/console/hooks/axis-motion";
import { useCoupledSetupLock } from "@/app/pages/console/hooks/coupled-setup-lock";
import { resolveMotorModelName, resolvePlcModelName } from "@/app/pages/console/hooks/motor-config";
import { busNoCode } from "@/app/pages/console/hooks/motor-mid";
import { formatPlcDisplayName } from "@/app/pages/console/hooks/plc-display-name";
import {
  formatRealAxisModel,
  formatRealAxisPosition,
  formatScannedPlcModel,
  normalizeIp,
  type RealAxis,
} from "@/app/pages/console/hooks/plc-online";
import { reportMasterScanFailure, usePlcRuntime } from "@/app/pages/console/hooks/plc-runtime-provider";
import {
  NO_SCAN_CHOICES,
  planScan,
  portKey,
  type MasterPlan,
  type NewMasterPlan,
  type PortPlan,
  type ScanChanges,
  type ScanChoices,
} from "@/app/pages/console/hooks/scan-changes";
import { readSeenScan, rememberSeen, writeSeenScan } from "@/app/pages/console/hooks/scan-memory";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import type { BusNo, Motor, Plc } from "../config-wizard-types";

type ScanResultDialogProps = {
  open: boolean;
  /** 从哪台主控点进来的，打开时滚到它 */
  plcId?: number;
  onClose: () => void;
};

const CARD = "space-y-1 rounded-md bg-muted p-2";
const ROW =
  "flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-input-background px-3 py-1.5 text-body-sm pointer-coarse:min-h-11";
const FOOTER_BUTTON =
  "inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-body-sm hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11";
const SELECT =
  "h-8 rounded-md border border-border/60 bg-background px-2 text-body-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11";
const MONO = "font-mono text-mono-sm tabular-nums";
/** 「作为」里新主控那一项；主控 id 从 1 起 */
const NEW_MASTER = "0";

const span = (busNo: BusNo, from: number, count: number) => {
  const first = formatRealAxisPosition({ busNo, index: from });
  return count > 1 ? `${first} ~ ${formatRealAxisPosition({ busNo, index: from + count - 1 })}` : first;
};

/** C-1 ~ C-3、C-6 */
const positionsOf = (busNo: BusNo, indexes: readonly number[]) => {
  const runs: { from: number; count: number }[] = [];
  for (const index of indexes) {
    const run = runs.at(-1);
    if (run && run.from + run.count === index) run.count += 1;
    else runs.push({ from: index, count: 1 });
  }
  return runs.map(({ from, count }) => span(busNo, from, count)).join("、");
};

/** 500KG ×3、1T ×1；只有一种型号时不写台数 */
const modelsOf = (axes: readonly RealAxis[]) => {
  const counts = new Map<string, number>();
  for (const axis of axes) {
    const model = formatRealAxisModel(axis);
    counts.set(model, (counts.get(model) ?? 0) + 1);
  }
  return counts.size === 1 ? [...counts.keys()][0]!
    : [...counts].map(([model, count]) => `${model} ×${count}`).join("、");
};

const describeChanges = ({ newMasters, masters, ports, motorModels }: ScanChanges) => {
  const motors = newMasters.reduce((sum, { axes }) => sum + axes.length, 0) +
    ports.reduce((sum, { add }) => sum + add.length, 0);
  const removed = ports.reduce((sum, { remove }) => sum + remove.length, 0);
  const replaced = masters.filter(({ ip }) => ip).length;
  const models = motorModels.length + masters.filter(({ masterTypeId }) => masterTypeId).length;
  const added = [newMasters.length && `${newMasters.length} 台主控`, motors && `${motors} 台电机`]
    .filter(Boolean).join("、");
  return `已${[
    added && `加入 ${added}`, replaced && `替换 ${replaced} 台主控`,
    removed && `删除 ${removed} 台电机`, models && `改 ${models} 个型号`,
  ].filter(Boolean).join("，")}`;
};

const withItem = <T,>(set: ReadonlySet<T>, item: T, included: boolean): Set<T> => {
  const next = new Set(set);
  if (included) next.add(item);
  else next.delete(item);
  return next;
};
const withEntry = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V) => new Map(map).set(key, value);

/** 可勾选的一项处理；做不了时写明原因 */
const Fix = ({ label, name, checked, disabledReason, onChange }: {
  label: string; name: string; checked: boolean; disabledReason?: string | null; onChange: (checked: boolean) => void;
}) => (
  <label title={disabledReason ?? undefined}
    className={`ml-auto inline-flex items-center gap-2 pointer-coarse:min-h-11 ${disabledReason ? "opacity-40" : "cursor-pointer"}`}>
    <Checkbox checked={checked} disabled={Boolean(disabledReason)} aria-label={name}
      onCheckedChange={(value) => onChange(value === true)} />
    {label}
  </label>
);

const Tag = ({ warning = false, children }: { warning?: boolean; children: ReactNode }) => (
  <span className={`min-w-14 shrink-0 ${warning ? "text-warning" : "text-foreground"}`}>{children}</span>
);

/** 扫描主控的结果：只列和工程不一样的，选好怎么处理后一次应用 */
export const ScanResultDialog = ({ open, ...props }: ScanResultDialogProps) =>
  open ? <ScanResults {...props} /> : null;

const ScanResults = ({ plcId: targetPlcId, onClose }: Omit<ScanResultDialogProps, "open">) => {
  const { plcs, motors, objects, applyScanChanges } = useProjectStore();
  const { scan, scanAll, scanInBackground } = usePlcRuntime();
  const { readOnly, reason: readOnlyReason } = useSetupEditState();
  const { motorIds: locked } = useCoupledSetupLock();
  const projectId = useProject().currentProject?.id ?? "";
  // 上次取消过的主控照旧不勾
  const [choices, setChoices] = useState<ScanChoices>(() => ({
    ...NO_SCAN_CHOICES, skippedMasters: new Set(readSeenScan(projectId).masters),
  }));
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = useMemo(
    () => planScan(scan.masters ?? [], { plcs, motors }, choices, locked),
    [choices, locked, motors, plcs, scan.masters],
  );
  const same = plan.newMasters.length + plan.masters.length === 0;

  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (targetPlcId === undefined) return;
    bodyRef.current?.querySelector(`[data-scan-plc="${targetPlcId}"]`)?.scrollIntoView?.({ block: "start" });
  }, [targetPlcId]);

  const choose = (patch: (current: ScanChoices) => Partial<ScanChoices>) => {
    setError(null);
    setChoices((current) => ({ ...current, ...patch(current) }));
  };
  const setFixed = (ids: readonly number[], fixed: boolean) =>
    choose(({ fixedModels }) => ({
      fixedModels: ids.reduce<ReadonlySet<number>>((set, id) => withItem(set, id, fixed), fixedModels),
    }));
  const setPort = (plcId: number, busNo: BusNo, count: number, at?: number) =>
    choose(({ portChanges }) => ({ portChanges: withEntry(portChanges, portKey(plcId, busNo), { count, at }) }));

  const remember = (addedPlcIds: readonly number[] | null) => {
    if (projectId && scan.masters) {
      writeSeenScan(projectId, rememberSeen(readSeenScan(projectId), plan, addedPlcIds));
    }
  };
  const handleDismiss = () => {
    if (applying) return;
    if (!readOnly) remember(null);
    onClose();
  };
  const handleApply = async () => {
    if (readOnly || applying || plan.count === 0) return;
    setApplying(true);
    const result = await applyScanChanges(plan.changes);
    setApplying(false);
    if (!result.ok) {
      setError(result.reason);
      return;
    }
    remember(result.plcIds);
    toast.success(describeChanges(plan.changes));
    onClose();
    scanInBackground();
  };

  const renderNewMaster = ({ master, picked, replaceId, ports }: NewMasterPlan) => {
    const ip = normalizeIp(master.ip);
    const model = formatScannedPlcModel(master.plcModel);
    const taken = new Set(plan.newMasters.filter((item) => item.master !== master).map((item) => item.replaceId));
    const replaceable = plan.missing.filter(({ id }) => !taken.has(id));
    return (
      <section key={ip} aria-label={`新主控 ${ip}`} className={CARD}>
        <div className={ROW}>
          <label className="inline-flex items-center gap-2 pointer-coarse:min-h-11">
            {!readOnly && (
              <Checkbox checked={picked} aria-label={`加入 ${ip}`}
                onCheckedChange={(value) => choose(({ skippedMasters }) => ({
                  skippedMasters: withItem(skippedMasters, ip, value !== true),
                }))} />
            )}
            新主控
          </label>
          <span className={MONO}>{ip}</span>
          <span className={`min-w-0 truncate ${model.startsWith("未知型号") ? "text-warning" : "text-muted-foreground"}`}>{model}</span>
          {ports.length === 0 && <span className="ml-auto text-muted-foreground">没有电机</span>}
          {replaceId === null && ports.map(({ busNo, total, count }, index) => (
            <span key={busNo} className={`inline-flex items-center gap-2 ${index === 0 ? "ml-auto" : ""}`}>
              <span className="text-muted-foreground">{ports.length > 1 ? `${busNoCode(busNo)} 口` : "电机"}</span>
              {readOnly || !picked ? <span className={MONO}>{total} 台</span> : (
                <NumericInput className="w-28" aria-label={`${ip} ${busNoCode(busNo)} 口加入台数`} unit={`/ ${total}`}
                  value={count} min={0} max={total} step={1} precision={0}
                  onChange={(next) => choose(({ newMasterCounts }) => ({
                    newMasterCounts: withEntry(newMasterCounts, portKey(ip, busNo), next),
                  }))} />
              )}
            </span>
          ))}
        </div>
        {picked && !readOnly && replaceable.length > 0 && (
          <RadioGroup aria-label={`${ip} 作为`} className={ROW} value={String(replaceId ?? NEW_MASTER)}
            onValueChange={(value) => choose(({ replacements }) => {
              const next = new Map(replacements);
              if (value === NEW_MASTER) next.delete(ip);
              else next.set(ip, Number(value));
              return { replacements: next };
            })}>
            <span className="text-muted-foreground">作为</span>
            {[null, ...replaceable].map((plc) => {
              const label = plc ? `替换 ${formatPlcDisplayName(plcs, plc)}（没扫到）` : "新主控";
              return (
                <label key={plc?.id ?? NEW_MASTER} className="inline-flex cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
                  <RadioGroupItem value={String(plc?.id ?? NEW_MASTER)} aria-label={label} />
                  {label}
                </label>
              );
            })}
          </RadioGroup>
        )}
      </section>
    );
  };

  const usedBy = (list: readonly Motor[]) => {
    const ids = new Set(list.map(({ controlledObjectId }) => controlledObjectId));
    return objects.filter(({ id }) => ids.has(id)).map(({ name }) => name).join("、");
  };

  /** 接在哪里、拆掉的是哪台：电机按口内先后对应实轴，位置错了后面每台都会错位 */
  const renderPosition = (plc: Plc, { busNo, motors: own, surplus, change, minAt }: PortPlan) => {
    const adding = change.change > 0;
    const last = own.length + Math.min(0, change.change);
    if (change.change === 0 || last <= minAt) return null;
    const label = adding ? "接在" : "拆掉的是";
    const describe = (at: number) => {
      if (adding) {
        return at === last ? `末尾（${span(busNo, last - 1, 1)} 之后）` : `${span(busNo, at, 1)} 之前`;
      }
      const users = usedBy(own.slice(at, at - surplus));
      return `${span(busNo, at, -surplus)}${users ? `（${users}）` : ""}`;
    };
    return (
      <label className="inline-flex basis-full items-center gap-2 text-muted-foreground">
        {label}
        <select className={SELECT} value={change.at} aria-label={`${formatPlcDisplayName(plcs, plc)} ${busNoCode(busNo)} 口${label}`}
          onChange={(event) => setPort(plc.id, busNo, Math.abs(change.change), Number(event.target.value))}>
          {Array.from({ length: last - minAt + 1 }, (_, index) => last - index).map((at) => (
            <option key={at} value={at}>{describe(at)}</option>
          ))}
        </select>
      </label>
    );
  };

  const renderPort = (plc: Plc, port: PortPlan) => {
    const { busNo, motors: own, axes, surplus, change, minAt, modelDiffs } = port;
    const master = formatPlcDisplayName(plcs, plc);
    const owner = `${master} ${busNoCode(busNo)} 口`;
    // 接在中间时写新电机会占的位置，否则写多出来的是哪几台
    const inserting = change.change > 0 && change.at < own.length;
    const extra = inserting ? { from: change.at, count: change.change } : { from: own.length, count: surplus };
    const lostFrom = change.change < 0 ? change.at : axes.length;
    const users = usedBy(own.slice(lostFrom, lostFrom - surplus));
    return (
      <div key={busNo} className="space-y-1">
        {surplus > 0 && (
          <div className={ROW}>
            <Tag>多 {surplus} 台</Tag>
            <span className={MONO}>{span(busNo, extra.from, extra.count)}</span>
            <span className="min-w-0 truncate text-muted-foreground">
              {modelsOf(axes.slice(extra.from, extra.from + extra.count))}
            </span>
            {!readOnly && (
              <span className="ml-auto inline-flex items-center gap-2">
                <span className="text-muted-foreground">加入</span>
                <NumericInput className="w-28" aria-label={`${owner}加入台数`} unit={`/ ${surplus}`}
                  value={change.change} min={0} max={surplus} step={1} precision={0}
                  onChange={(next) => setPort(plc.id, busNo, next)} />
                {change.change < surplus && (
                  <button type="button" aria-label={`${owner}全部加入`} className={FOOTER_BUTTON}
                    onClick={() => setPort(plc.id, busNo, surplus)}>全部</button>
                )}
              </span>
            )}
            {!readOnly && renderPosition(plc, port)}
          </div>
        )}
        {surplus < 0 && (
          <div className={ROW}>
            <Tag warning>没扫到</Tag>
            <span className={MONO}>{span(busNo, lostFrom, -surplus)}</span>
            {users && <span className="min-w-0 truncate text-muted-foreground">{users} 在用</span>}
            {!readOnly && (
              <Fix label="从工程删除" name={`${owner}从工程删除没扫到的电机`} checked={change.change < 0}
                disabledReason={minAt > own.length + surplus ? COUPLED_SETUP_REASON : null}
                onChange={(checked) => setPort(plc.id, busNo, checked ? -surplus : 0)} />
            )}
            {!readOnly && renderPosition(plc, port)}
          </div>
        )}
        {modelDiffs.map(({ productModel, axis, motors: different, fixable, fixed }) => {
          const known = axis.productModel !== null;
          const positions = positionsOf(busNo, different.map(({ index }) => index));
          return (
            <div key={`${productModel}/${axis.gourdNo}`} className={ROW}>
              <Tag warning={known}>{known ? "型号不同" : "型号未知"}</Tag>
              <span className={MONO}>{positions}</span>
              <span className="min-w-0 text-muted-foreground">
                工程 {resolveMotorModelName(productModel)}，实际 {formatRealAxisModel(axis)}
              </span>
              {!readOnly && known && (
                <Fix name={`${master} ${positions} 改成实际型号`} checked={fixed}
                  label={fixable.length > 0 && fixable.length < different.length
                    ? `改成实际型号（${fixable.length} 台，其余已耦合）` : "改成实际型号"}
                  disabledReason={fixable.length === 0 ? COUPLED_SETUP_REASON : null}
                  onChange={(checked) => setFixed(fixable, checked)} />
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderMaster = ({ plc, master, modelDiff, ports }: MasterPlan) => {
    const name = formatPlcDisplayName(plcs, plc);
    const ip = master ? normalizeIp(master.ip) : plc.ip;
    return (
      <section key={plc.id} aria-label={name} data-scan-plc={plc.id} className={`scroll-mt-4 ${CARD}`}>
        <div className={`flex flex-wrap items-center gap-x-3 px-1 text-body-sm ${master ? "min-h-8" : "min-h-10"}`}>
          {!master && <Tag warning>没扫到</Tag>}
          <span className="font-medium">{name}</span>
          <span className={`${MONO} text-muted-foreground`}>
            {ip === normalizeIp(plc.ip) ? plc.ip : `${plc.ip} → ${ip}`}
          </span>
        </div>
        {master && modelDiff && (
          <div className={ROW}>
            <Tag warning={modelDiff.known}>{modelDiff.known ? "型号不同" : "型号未知"}</Tag>
            <span className="min-w-0 text-muted-foreground">
              工程 {resolvePlcModelName(plc.masterTypeId)}，实际 {formatScannedPlcModel(master.plcModel)}
            </span>
            {!readOnly && modelDiff.typeId !== null && (
              <Fix label="改成实际型号" name={`${name} 改成实际型号`} checked={modelDiff.fixed}
                onChange={(checked) => setFixed([plc.id], checked)} />
            )}
          </div>
        )}
        {ports.map((port) => renderPort(plc, port))}
      </section>
    );
  };

  const matched = [
    plcs.length > plan.masters.length && `${plcs.length - plan.masters.length} 台主控`,
    plan.matchedMotors > 0 && `${plan.matchedMotors} 台电机`,
  ].filter(Boolean).join("、");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) handleDismiss(); }}>
      <DialogPortal>
        <DialogOverlay className="bg-background/80 backdrop-blur-sm" />
        <DialogPrimitive.Content
          data-guide="console-master-scan-dialog"
          aria-describedby={undefined}
          className="fixed top-[50%] left-[50%] z-50 flex max-h-[min(720px,calc(100vh-2rem))] w-[calc(100vw-2rem)] max-w-[600px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg bg-card shadow-[0_4px_24px_rgba(0,0,0,0.4)] outline-none"
        >
          <div className="flex h-12 shrink-0 items-center gap-3 bg-muted px-4">
            <DialogTitle className="text-heading-md font-semibold">扫描结果</DialogTitle>
            {!same && matched && (
              <span className="ml-auto truncate text-body-sm text-muted-foreground">其余 {matched}都对上了</span>
            )}
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="关闭"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm hover:bg-accent pointer-coarse:h-11 pointer-coarse:w-11 ${same || !matched ? "ml-auto" : ""}`}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <div ref={bodyRef} className="custom-scrollbar min-h-0 flex-auto space-y-2 overflow-y-auto bg-background p-4">
            {same ? (
              <p className="py-8 text-center text-body-sm text-muted-foreground">
                {plcs.length > 0 ? `${plcs.length} 台主控、${motors.length} 台电机都对上了` : "未发现主控"}
              </p>
            ) : (
              <>
                {plan.newMasters.map(renderNewMaster)}
                {plan.masters.map(renderMaster)}
              </>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 bg-muted px-4 py-3">
            <button
              type="button"
              onClick={() => { void scanAll().catch(reportMasterScanFailure); }}
              disabled={scan.scanning || applying}
              className={FOOTER_BUTTON}
            >
              {scan.scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              重新扫描
            </button>
            {(error ?? (same ? null : readOnlyReason)) && (
              <span role={error ? "alert" : undefined} className="min-w-0 text-body-sm text-warning">
                {error ?? readOnlyReason}
              </span>
            )}
            <span className="flex-1" />
            <button type="button" onClick={handleDismiss} disabled={applying} className={FOOTER_BUTTON}>
              {same || readOnly ? "关闭" : "暂不处理"}
            </button>
            {!same && !readOnly && (
              <button
                data-guide="console-master-scan-apply"
                type="button"
                disabled={plan.count === 0 || applying || scan.scanning}
                onClick={() => void handleApply()}
                className="min-h-9 rounded-md bg-primary px-4 text-body-sm font-semibold text-primary-foreground disabled:opacity-40 pointer-coarse:min-h-11"
              >
                {plan.count > 0 ? `应用 ${plan.count} 项` : "应用"}
              </button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
};
