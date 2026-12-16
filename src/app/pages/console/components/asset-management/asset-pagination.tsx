import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ASSET_PAGE_SIZE } from "@shared/asset/types";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Pagination } from "@/app/components/ui/pagination";

export function assetReader() {
  if (!window.assetAPI) throw new Error("资产数据库读取服务不可用");
  return window.assetAPI;
}

export function useAssetRead<T>(read: () => Promise<T>, revision: number) {
  const [result, setResult] = useState<{ read: typeof read; value?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(read).then((value) => {
      if (active) setResult({ read, value });
    }).catch((error) => {
      if (active) setResult({ read, error: error instanceof Error ? error.message : "资产数据读取失败" });
    });
    return () => { active = false; };
  }, [read, revision]);
  return result?.read === read ? result : undefined;
}

/** 新设备或新筛选从第一页开始；删除最后一条时跟随数据库返回的有效页。 */
export function useAssetPage<T extends { page: number }>(read: (page: number) => Promise<T>, revision: number) {
  const [cursor, setCursor] = useState<{ read: typeof read; page: number }>();
  const requestedPage = cursor?.read === read ? cursor.page : 1;
  const query = useCallback(() => read(requestedPage), [read, requestedPage]);
  const result = useAssetRead(query, revision);
  const setPage = useCallback((page: number) => setCursor({ read, page }), [read]);
  const actualPage = result?.value?.page;
  useEffect(() => {
    if (actualPage !== undefined && actualPage !== requestedPage) setPage(actualPage);
  }, [actualPage, requestedPage, setPage]);
  return { result, setPage };
}

export function AssetPager({ label, page, total, onPageChange }: {
  label: string; page: number; total: number; onPageChange: (page: number) => void;
}) {
  if (total <= ASSET_PAGE_SIZE) return null;
  const pages = Math.ceil(total / ASSET_PAGE_SIZE);
  return (
    <Pagination aria-label={label + "分页"} className="shrink-0 items-center gap-1 bg-muted/40 px-1 py-1 text-body-sm">
      <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="上一页"
        title="上一页" disabled={page <= 1} onClick={() => onPageChange(page - 1)}><ChevronLeft /></Button>
      <Input type="number" aria-label={label + "当前页"} title="输入页码，按回车跳转" min={1} max={pages} value={page}
        className="h-7 w-12 px-1 text-center font-mono tabular-nums"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const value = event.currentTarget.valueAsNumber;
          if (Number.isInteger(value)) onPageChange(Math.min(pages, Math.max(1, value)));
        }} />
      <span className="whitespace-nowrap font-mono tabular-nums text-muted-foreground">/ {pages} 页</span>
      <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="下一页"
        title="下一页" disabled={page >= pages} onClick={() => onPageChange(page + 1)}><ChevronRight /></Button>
    </Pagination>
  );
}
