"use client";

import { useEffect, useMemo, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { uploadFile, useSignedUrls } from "@/lib/client/tutor";
import { MAX_TASK_PHOTOS } from "@/lib/tasks";

/** 上傳到 tutor-files 的 t/<交辦 id>/…（0047：老闆、被交辦的人可傳可看） */
export async function uploadTaskPhotos(taskId: string, files: File[]): Promise<{ paths: string[]; failed: number }> {
  const paths: string[] = [];
  let failed = 0;
  for (const f of files) {
    const path = `t/${taskId}/${crypto.randomUUID()}.jpg`;
    if (await uploadFile(path, f)) failed++;
    else paths.push(path);
  }
  return { paths, failed };
}

/** 唯讀縮圖列，點開看原圖 */
export function PhotoStrip({ paths, size = 56 }: { paths: string[]; size?: number }) {
  const urls = useSignedUrls(paths).data;
  if (!paths.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {paths.map((p) => {
        const u = urls?.get(p);
        return u ? (
          <a key={p} href={u} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={u} alt="" className="rounded border object-cover" style={{ width: size, height: size }} />
          </a>
        ) : (
          <div key={p} className="animate-pulse rounded border bg-muted" style={{ width: size, height: size }} />
        );
      })}
    </div>
  );
}

/** 可增刪的照片欄位：已存的（paths）＋這次新選的（added） */
export function PhotoField({
  kept,
  onKeptChange,
  added,
  onAddedChange,
  label = "照片",
}: {
  kept: string[];
  onKeptChange: (v: string[]) => void;
  added: File[];
  onAddedChange: (v: File[]) => void;
  label?: string;
}) {
  const urls = useSignedUrls(kept).data;
  const previews = useMemo(() => added.map((f) => URL.createObjectURL(f)), [added]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);
  const [warn, setWarn] = useState("");
  const room = MAX_TASK_PHOTOS - kept.length - added.length;
  return (
    <div className="space-y-1.5">
      <div className="text-sm font-medium">{label}</div>
      <div className="flex flex-wrap gap-2">
        {kept.map((p) => (
          <div key={p} className="relative">
            {urls?.get(p) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={urls.get(p)} alt="" className="size-16 rounded border object-cover" />
            ) : (
              <div className="size-16 animate-pulse rounded border bg-muted" />
            )}
            <button
              type="button"
              aria-label="拿掉這張"
              onClick={() => onKeptChange(kept.filter((x) => x !== p))}
              className="absolute -top-1.5 -right-1.5 rounded-full bg-foreground p-0.5 text-background"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {previews.map((u, i) => (
          <div key={u} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={u} alt="" className="size-16 rounded border object-cover" />
            <button
              type="button"
              aria-label="拿掉這張"
              onClick={() => onAddedChange(added.filter((_, j) => j !== i))}
              className="absolute -top-1.5 -right-1.5 rounded-full bg-foreground p-0.5 text-background"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {room > 0 && (
          <label className="flex size-16 cursor-pointer flex-col items-center justify-center rounded border border-dashed text-xs text-muted-foreground hover:bg-accent">
            <ImagePlus className="size-5" />
            加照片
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                setWarn(files.length > room ? `最多 ${MAX_TASK_PHOTOS} 張，多的沒有加進來` : "");
                onAddedChange([...added, ...files.slice(0, room)]);
              }}
            />
          </label>
        )}
      </div>
      {warn && <p className="text-xs text-amber-700">{warn}</p>}
    </div>
  );
}
