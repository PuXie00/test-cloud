import { useState, type FormEvent } from "react";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import { VIEWPORT_NAME_LIMIT, writeViewportBookmarks, type ViewportBookmark } from "./viewport-bookmarks";

type Props = {
  projectId: string;
  draft: Omit<ViewportBookmark, "name">;
  bookmarks: ViewportBookmark[];
  onChange: (bookmarks: ViewportBookmark[]) => void;
  onClose: () => void;
};

export function ViewportBookmarksDialog({ projectId, draft, bookmarks, onChange, onClose }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);

  const persist = (next: ViewportBookmark[]) => {
    try {
      writeViewportBookmarks(projectId, next);
      onChange(next);
      setError("");
      return true;
    } catch {
      setError("无法写入本机的视口设置");
      return false;
    }
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    if (bookmarks.some((bookmark) => bookmark.name === trimmed)) {
      setError("已有同名视口，请使用其他名称");
      return;
    }
    if (persist([...bookmarks, { ...draft, name: trimmed }])) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="z-[220] sm:max-w-md">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>保存当前视口</DialogTitle>
            <DialogDescription>命名后可从「视图 → 已保存视口」切换。本机按工程保存。</DialogDescription>
          </DialogHeader>
          <label className="grid gap-2 text-body-sm">
            视口名称
            <Input value={name} maxLength={VIEWPORT_NAME_LIMIT} placeholder="例如：舞台总览"
              onChange={(event) => { setName(event.target.value); setError(""); }} />
          </label>
          {bookmarks.length > 0 && (
            <ul aria-label="已保存视口" className="max-h-48 divide-y divide-border overflow-auto rounded-md border border-border">
              {bookmarks.map((bookmark) => (
                <li key={bookmark.name} className="flex min-w-0 items-center gap-2 px-3 py-1">
                  <span className="min-w-0 flex-1 truncate text-body-sm" title={bookmark.name}>{bookmark.name}</span>
                  {deleting === bookmark.name ? (
                    <>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(null)}>取消</Button>
                      <Button type="button" variant="destructive" size="sm" onClick={() => {
                        if (persist(bookmarks.filter((item) => item.name !== bookmark.name))) setDeleting(null);
                      }}>确认删除</Button>
                    </>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" aria-label={`删除视口 ${bookmark.name}`}
                      onClick={() => setDeleting(bookmark.name)}>删除</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-body-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>关闭</Button>
            <Button type="submit" disabled={!name.trim()}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
