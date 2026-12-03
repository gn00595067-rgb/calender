"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Car, Loader2 } from "lucide-react";
import { PageHeader } from "@/components/app/page-header";
import { EmptyState, ListSkeleton } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppData } from "@/components/app/app-data";
import { createClient } from "@/lib/supabase/client";
import { taipeiDateEndExclusiveUtcISO, taipeiDateStartUtcISO, taipeiTodayStr, taipeiWallToUtcISO } from "@/lib/date";
import { dayLabel, driverFromRow, driverLegs, legLine } from "@/lib/driver";
import {
  BOOKING_MODES,
  DEFAULT_FROM,
  DEFAULT_TRAVEL,
  TRAVEL_OPTIONS,
  bookingTimes,
  clashes,
  clashText,
  driverWindows,
  hmToMin,
  minToHm,
  type BookingMode,
} from "@/lib/driver-booking";
import { bookDriverAction, cancelBookingAction } from "@/lib/actions/booking";
import { cn } from "@/lib/utils";

/**
 * 預約用車（公司財務人員，分享身分「用車預約」）：預約司機接送自己，只看得到自己預約的。
 * 跟司機其他趟次衝突時提醒（只顯示時段），確認後仍可預約。
 * spec：docs/specs/用車預約-財務人員.md
 */

const selectCls =
  "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 分享「用車預約」給我的分類 */
function useBookerCalendars(meId: string) {
  return useQuery({
    queryKey: ["booker-calendars", meId],
    queryFn: async () => {
      const supabase = createClient();
      const { data: shares, error } = await supabase
        .from("calendar_shares")
        .select("calendar_id")
        .eq("member_id", meId)
        .eq("role", "booker");
      if (error) throw new Error(error.message);
      const ids = (shares ?? []).map((s) => s.calendar_id);
      if (ids.length === 0) return [];
      const { data: cals } = await supabase.from("calendars").select("id, name").in("id", ids);
      return cals ?? [];
    },
  });
}

export default function BookDriverPage() {
  const { me } = useAppData();
  const qc = useQueryClient();
  const today = taipeiTodayStr();
  const calsQ = useBookerCalendars(me.id);
  const cals = calsQ.data ?? [];

  const [calendarId, setCalendarId] = useState("");
  const [date, setDate] = useState(today);
  const [mode, setMode] = useState<BookingMode>("round");
  const [departTime, setDepartTime] = useState("");
  const [returnTime, setReturnTime] = useState("");
  const [travel, setTravel] = useState(DEFAULT_TRAVEL);
  const [from, setFrom] = useState(DEFAULT_FROM);
  const [to, setTo] = useState("");
  const [backTo, setBackTo] = useState("");
  const [purpose, setPurpose] = useState("");
  const [note, setNote] = useState("");
  const [serverClash, setServerClash] = useState<string | null>(null);
  // 取消要按兩次（手機上容易誤觸）
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const calId = calendarId || cals[0]?.id || "";

  const needGo = mode !== "from";
  const needBack = mode !== "to";
  const times = bookingTimes({
    date,
    mode,
    departTime: needGo ? departTime || null : null,
    returnTime: needBack ? returnTime || null : null,
    travelMinutes: travel,
  });
  const ready = !("error" in times);
  const mine = ready
    ? driverWindows({
        starts_at: taipeiWallToUtcISO(`${date}T${times.start}`),
        ends_at: taipeiWallToUtcISO(`${date}T${times.end}`),
        all_day: false,
        driver_trip: times.trip,
        driver_pickup_minutes: travel,
      })
    : [];

  // 這天司機已經有的趟次（只有時段）
  const busyQ = useQuery({
    queryKey: ["driver-busy", date],
    enabled: !!date,
    queryFn: async () => {
      const { data, error } = await createClient().rpc("driver_busy", {
        p_from: taipeiDateStartUtcISO(date),
        p_to: taipeiDateEndExclusiveUtcISO(date),
      });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const busyWindows = useMemo(() => (busyQ.data ?? []).flatMap(driverWindows), [busyQ.data]);
  const hit = clashes(mine, busyWindows);
  const dayBusy = clashes([{ s: 0, e: Number.MAX_SAFE_INTEGER }], busyWindows);

  // 我的預約（今天以後）
  const myQ = useQuery({
    queryKey: ["my-bookings", me.id],
    queryFn: async () => {
      const { data, error } = await createClient()
        .from("events")
        .select("*")
        .eq("creator_id", me.id)
        .eq("needs_driver", true)
        .gte("ends_at", taipeiDateStartUtcISO(today))
        .order("starts_at");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const reset = () => {
    setDepartTime("");
    setReturnTime("");
    setTo("");
    setBackTo("");
    setPurpose("");
    setNote("");
    setServerClash(null);
  };

  const submit = (allowBusy: boolean) => {
    if (!calId) return;
    startTransition(async () => {
      const res = await bookDriverAction({
        calendarId: calId,
        date,
        mode,
        departTime: needGo ? departTime || null : null,
        returnTime: needBack ? returnTime || null : null,
        travelMinutes: travel,
        from,
        to,
        backTo: backTo || from,
        purpose,
        note,
        allowBusy,
      });
      if (!res.ok) return void toast.error(res.error);
      if ("clash" in res.data) {
        setServerClash(res.data.clash);
        return;
      }
      toast.success("已預約，司機行程已更新");
      reset();
      await qc.invalidateQueries({ queryKey: ["my-bookings"] });
      await qc.invalidateQueries({ queryKey: ["driver-busy"] });
    });
  };

  const cancel = (id: string) =>
    startTransition(async () => {
      const res = await cancelBookingAction(id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("已取消預約");
      await qc.invalidateQueries({ queryKey: ["my-bookings"] });
      await qc.invalidateQueries({ queryKey: ["driver-busy"] });
    });

  if (calsQ.isLoading) return <ListSkeleton rows={4} />;
  if (cals.length === 0)
    return (
      <EmptyState
        icon={Car}
        title="還沒有可以預約的分類"
        description="請管理者在「分享與權限」把用車的分類以「用車預約」身分分享給你。"
      />
    );

  const clashMsg = serverClash ?? (hit.length ? clashText(hit) : null);

  return (
    // 底部留白：右下角「開啟提醒通知」浮動鈕會蓋住最後一筆的「取消」
    <div className="mx-auto max-w-2xl pb-24">
      <PageHeader title="預約用車" description="預約司機接送；送出就成立，司機行程會自動更新。" />

      <div className="space-y-4 rounded-xl border bg-card p-4">
        {cals.length > 1 && (
          <div className="space-y-1.5">
            <Label className="text-xs">預約到</Label>
            <select className={selectCls} value={calId} onChange={(e) => setCalendarId(e.target.value)}>
              {cals.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs">日期</Label>
            <Input
              type="date"
              min={today}
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setServerClash(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">單程大約多久</Label>
            <select
              className={selectCls}
              value={travel}
              onChange={(e) => {
                setTravel(Number(e.target.value));
                setServerClash(null);
              }}
            >
              {TRAVEL_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  約 {m} 分鐘
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="接送方式">
          {BOOKING_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={mode === m.value}
              onClick={() => {
                setMode(m.value);
                setServerClash(null);
              }}
              className={cn(
                "rounded-full border px-3 py-1 text-sm transition touch:py-2",
                mode === m.value ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>

        {needGo ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">從哪裡出發</Label>
              <Input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="公司" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">要去哪裡</Label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="例：國稅局中正分局" />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">去哪裡接</Label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="例：國稅局中正分局" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">送到哪裡</Label>
              <Input value={backTo || from} onChange={(e) => setBackTo(e.target.value)} placeholder="公司" />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          {needGo && (
            <div className="space-y-1.5">
              <Label className="text-xs">幾點出發</Label>
              <Input
                type="time"
                value={departTime}
                onChange={(e) => {
                  setDepartTime(e.target.value);
                  setServerClash(null);
                }}
              />
            </div>
          )}
          {needBack && (
            <div className="space-y-1.5">
              <Label className="text-xs">幾點來接{needGo ? "（回程）" : ""}</Label>
              <Input
                type="time"
                value={returnTime}
                onChange={(e) => {
                  setReturnTime(e.target.value);
                  setServerClash(null);
                }}
              />
            </div>
          )}
        </div>
        {mode === "round" && (
          <div className="space-y-1.5">
            <Label className="text-xs">回程送到</Label>
            <Input value={backTo} onChange={(e) => setBackTo(e.target.value)} placeholder={`空白＝${from || "公司"}`} />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-xs">事由（選填）</Label>
            <Input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="例：送報稅資料" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">給司機的備註（選填）</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：大門口等" />
          </div>
        </div>

        {/* 預覽：司機會看到的樣子 */}
        <div className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
          {"error" in times ? (
            <span className="text-muted-foreground">{times.error}</span>
          ) : (
            <div className="space-y-0.5">
              {needGo && (
                <div>
                  {departTime} 出發｜{from || "公司"} → {to || "（目的地）"}｜約 {times.start} 到
                </div>
              )}
              {needBack && (
                <div>
                  {returnTime} 來接｜{to || "（地點）"} → {backTo || from || "公司"}｜約{" "}
                  {minToHm(hmToMin(returnTime) + travel)} 到
                </div>
              )}
            </div>
          )}
        </div>

        {clashMsg && (
          <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-medium">{clashMsg}，可能會撞到。</div>
              <div className="text-xs">建議換個時間；確定要約，請按「仍要預約」，管理者會收到通知再協調。</div>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2">
          {clashMsg ? (
            <Button onClick={() => submit(true)} disabled={!ready || !to.trim() || pending} variant="outline">
              {pending && <Loader2 className="size-4 animate-spin" />}
              仍要預約
            </Button>
          ) : (
            <Button onClick={() => submit(false)} disabled={!ready || !to.trim() || !from.trim() || pending}>
              {pending && <Loader2 className="size-4 animate-spin" />}
              預約
            </Button>
          )}
        </div>

        {dayBusy.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {dayLabel(taipeiDateStartUtcISO(date))} 司機已有接送：
            {dayBusy.map((w) => `${new Date(w.s).toLocaleTimeString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 5)}–${new Date(w.e).toLocaleTimeString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 5)}`).join("、")}
          </p>
        )}
      </div>

      <h2 className="mb-2 mt-6 text-sm font-semibold">我的預約</h2>
      {myQ.isLoading ? (
        <ListSkeleton rows={2} />
      ) : (myQ.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">還沒有預約。</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {(myQ.data ?? []).map((e) => {
            const legs = driverLegs({ ...e, subjectNames: [], driver: driverFromRow(e) });
            return (
              <li key={e.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <div>
                  <div className="font-medium">
                    {dayLabel(e.starts_at)} {e.title}
                  </div>
                  {legs.map((l) => (
                    <div key={l.kind} className="text-xs text-muted-foreground">
                      {legLine(l, false)}
                    </div>
                  ))}
                </div>
                {confirmId === e.id ? (
                  <Button size="sm" variant="destructive" disabled={pending} onClick={() => cancel(e.id)}>
                    確定取消
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirmId(e.id)}>
                    取消
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
