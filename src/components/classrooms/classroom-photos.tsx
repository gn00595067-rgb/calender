"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { classroomPhotoFolder, useClassroomPhotos } from "@/lib/client/classrooms";
import { removeFiles, uploadFile, useSignedUrls } from "@/lib/client/tutor";

/**
 * 教室照片區（教室給的簡章、規則截圖）：縮圖點開看原圖；editable 時可加、可刪。
 * spec：docs/specs/教室資料-照片.md
 */
export function ClassroomPhotos({ classroomId, editable }: { classroomId: string; editable: boolean }) {
  const qc = useQueryClient();
  const photos = useClassroomPhotos(classroomId);
  const paths = photos.data ?? [];
  const urls = useSignedUrls(paths);
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["classroom-photos", classroomId] });

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    let failed = 0;
    let lastErr = "";
    for (const f of Array.from(files)) {
      const err = await uploadFile(`${classroomPhotoFolder(classroomId)}/${crypto.randomUUID()}.jpg`, f);
      if (err) {
        failed++;
        lastErr = err;
      }
    }
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
    if (failed) toast.error(`${failed} 張沒傳成功：${lastErr}`);
    else toast.success(`已加入 ${files.length} 張照片`);
    refresh();
  }

  async function remove(path: string) {
    if (!window.confirm("確定刪除這張照片？")) return;
    const err = await removeFiles([path]);
    if (err) return void toast.error(err);
    refresh();
  }

  if (!editable && paths.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {paths.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {paths.map((p) => {
            const url = urls.data?.get(p);
            return (
              <div key={p} className="relative">
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="block size-20 overflow-hidden rounded-md border bg-muted"
                  aria-label="看原圖"
                >
                  {url && (
                    // 私有檔案的暫時網址，不走 next/image
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={url} alt="教室照片" className="size-full object-cover" />
                  )}
                </a>
                {editable && (
                  <button
                    type="button"
                    onClick={() => remove(p)}
                    className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border bg-background shadow-sm"
                    aria-label="刪除照片"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {editable && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => void add(e.target.files)}
          />
          <Button size="sm" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
            {busy ? "上傳中…" : "加照片"}
          </Button>
        </>
      )}
    </div>
  );
}
