/**
 * 司機接送：由行程推出「去程／回程」各趟，並排成給司機看的純文字時間表。
 * spec：docs/specs/司機接送.md
 */
import { D } from "@/lib/date";

export type DriverTrip = "to" | "from" | "round";

export const DRIVER_TRIPS: { value: DriverTrip; label: string }[] = [
  { value: "round", label: "來回" },
  { value: "to", label: "只有去程" },
  { value: "from", label: "只有回程" },
];

/** 去程提早上車的選項（分鐘）：90 分內每 5 分一格（Elsa 11/19：選項太少），再加 105、120 */
export const DRIVER_PICKUP_OPTIONS = [...Array.from({ length: 19 }, (_, i) => i * 5), 105, 120];
export const DEFAULT_PICKUP_MINUTES = 30;
/** 上車地點／回程下車地點空白時的預設稱呼 */
export const DEFAULT_PICKUP_PLACE = "家";

export interface DriverInfo {
  trip: DriverTrip;
  pickupMinutes: number;
  /** 去程上車地點；空＝家 */
  pickupLocation: string | null;
  /** 回程送到哪；空＝家（Peggy 回饋：從公司出發、回程要回家，不是回公司） */
  dropoffLocation: string | null;
  note: string | null;
  /** 乘客姓名（沒有主角時用，如公司財務人員預約；0042 前為 null） */
  passenger?: string | null;
}

/** 行程原始列 → 司機資訊（沒勾需要司機、或 0009 前的庫為 null） */
export function driverFromRow(row: {
  needs_driver?: boolean;
  driver_trip?: DriverTrip | null;
  driver_pickup_minutes?: number | null;
  driver_pickup_location?: string | null;
  driver_dropoff_location?: string | null;
  driver_note?: string | null;
  driver_passenger?: string | null;
}): DriverInfo | null {
  if (!row.needs_driver) return null;
  const trip = row.driver_trip ?? "round";
  return {
    trip,
    pickupMinutes: row.driver_pickup_minutes ?? DEFAULT_PICKUP_MINUTES,
    pickupLocation: row.driver_pickup_location ?? null,
    // 0019 前「只有回程」把目的地存在上車地點欄，沿用；來回則回程預設回家
    dropoffLocation:
      row.driver_dropoff_location ?? (trip === "from" ? row.driver_pickup_location ?? null : null),
    note: row.driver_note ?? null,
    passenger: row.driver_passenger ?? null,
  };
}

/** 行程需要的最少欄位 */
export interface DriverEventLike {
  id: string;
  title: string;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  subjectNames: string[];
  driver: DriverInfo | null;
}

/** 一趟車 */
export interface DriverLeg {
  eventId: string;
  kind: "to" | "from";
  /** 上車時間（UTC ISO） */
  at: string;
  from: string;
  to: string;
  passengers: string;
  title: string;
  note: string | null;
  allDay: boolean;
  /** 來回的其中一趟（回程上車處就是去程目的地） */
  roundTrip: boolean;
}

/** 一筆行程拆成去程／回程（來回＝兩趟） */
export function driverLegs(e: DriverEventLike): DriverLeg[] {
  if (!e.driver) return [];
  const home = e.driver.pickupLocation?.trim() || DEFAULT_PICKUP_PLACE;
  const back = e.driver.dropoffLocation?.trim() || DEFAULT_PICKUP_PLACE;
  const dest = e.location?.trim() || "（地點未填）";
  const base = {
    eventId: e.id,
    passengers: e.subjectNames.length
      ? e.subjectNames.join("、")
      : e.driver.passenger?.trim() || "本人",
    title: e.title,
    note: e.driver.note,
    allDay: e.all_day,
    roundTrip: e.driver.trip === "round",
  };
  const legs: DriverLeg[] = [];
  if (e.driver.trip !== "from") {
    const at = new Date(
      new Date(e.starts_at).getTime() - (e.all_day ? 0 : e.driver.pickupMinutes) * 60000,
    ).toISOString();
    legs.push({ ...base, kind: "to", at, from: home, to: dest });
  }
  if (e.driver.trip !== "to") {
    legs.push({ ...base, kind: "from", at: e.ends_at, from: dest, to: back, note: null });
  }
  return legs;
}

/** 「10/6（一）」 */
export function dayLabel(iso: string): string {
  return `${D.dateShort(iso)}（${D.weekday(iso).replace("週", "")}）`;
}

/** 台北曆日 yyyy-MM-dd（分組用） */
function dayKey(iso: string): string {
  return new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Taipei" }).slice(0, 10);
}

/** 各趟依上車時間排序後按日期分組 */
export function groupLegsByDay(legs: DriverLeg[]): { day: string; label: string; legs: DriverLeg[] }[] {
  const sorted = [...legs].sort((a, b) => a.at.localeCompare(b.at));
  const groups: { day: string; label: string; legs: DriverLeg[] }[] = [];
  for (const l of sorted) {
    const day = dayKey(l.at);
    let g = groups.at(-1);
    if (!g || g.day !== day) {
      g = { day, label: dayLabel(l.at), legs: [] };
      groups.push(g);
    }
    g.legs.push(l);
  }
  return groups;
}

/** 長途／機場／高鐵：司機要先估車程，目的地提前講（Peggy 車上守則的例外） */
const TELL_AHEAD = /機場|航廈|高鐵|車站|台鐵/;

/** 司機自己去辦事（乘客就是司機，如送車去改裝廠）：沒有要保密的對象 */
function isDriverOwnErrand(l: Pick<DriverLeg, "passengers">): boolean {
  return l.passengers.includes("司機");
}

/** 去程目的地要不要先告訴司機（守則：上車再講，長途例外） */
export function tellDestAhead(to: string): boolean {
  return TELL_AHEAD.test(to);
}

/**
 * 照守則藏起來的地點：去程目的地、來回的回程上車處（＝去程目的地，寫了等於洩漏；
 * 秘書 12/7：「一個上車再講、一個寫好上車點，那意義是什麼？」）。
 * 長途、司機自己的事不藏；只有回程（沒有去程）要寫，不然司機不知道去哪接。
 */
function hiddenLeg(l: DriverLeg): { from: string; to: string } {
  if (isDriverOwnErrand(l)) return { from: l.from, to: l.to };
  if (l.kind === "to") return { from: l.from, to: tellDestAhead(l.to) ? l.to : "（上車再講）" };
  if (l.roundTrip && !tellDestAhead(l.from)) return { from: "（去程下車處）", to: l.to };
  return { from: l.from, to: l.to };
}

/**
 * 一趟的單行文字：「08:30 去程｜家 → 台北醫院｜小明｜回診｜備註」。
 * hideDest：照車上守則，去程目的地寫「上車再講」（機場、高鐵例外）。
 */
export function legLine(l: DriverLeg, showTitle: boolean, hideDest = false): string {
  const time = l.allDay ? "整日" : D.time(l.at);
  const { from, to } = hideDest ? hiddenLeg(l) : l;
  const parts = [
    `${time} ${l.kind === "to" ? "去程" : "回程"}`,
    `${from} → ${to}`,
    l.passengers,
  ];
  if (showTitle) parts.push(l.title);
  if (l.note) parts.push(`備註：${l.note}`);
  return parts.join("｜");
}

/** 整份給司機的純文字（貼 LINE 用） */
export function driverScheduleText(
  legs: DriverLeg[],
  rangeLabel: string,
  showTitle: boolean,
  hideDest = false,
): string {
  const groups = groupLegsByDay(legs);
  if (groups.length === 0) return `【司機行程】${rangeLabel}\n\n這段期間沒有需要接送的行程。`;
  const body = groups
    .map((g) => [g.label, ...g.legs.map((l) => legLine(l, showTitle, hideDest))].join("\n"))
    .join("\n\n");
  return `【司機行程】${rangeLabel}\n\n${body}`;
}

/**
 * 一趟「直接轉給司機」的一句話（Peggy 12/7：時間到前一趟一趟傳，不用二次加工）。
 * 照車上守則：去程只說幾點到哪接人，目的地上車再講（長途／機場例外）；回程說幾點到哪接、回哪。
 * 不含行程名稱與備註（備註可能寫了要去辦什麼）。
 */
export function legForwardText(l: DriverLeg): string {
  const when = `${dayLabel(l.at)} ${l.allDay ? "整日" : D.time(l.at)}`;
  // 司機自己去辦事：沒有要接的人
  if (isDriverOwnErrand(l)) {
    return l.kind === "to" ? `${when} 從${l.from}出發去${l.to}` : `${when} 從${l.from}回${l.to}`;
  }
  const who = l.passengers === "本人" ? "" : l.passengers;
  if (l.kind === "to") {
    const ahead = tellDestAhead(l.to) ? `，要去${l.to}` : "";
    return `${when} 到${l.from}接${who || "人"}${ahead}`;
  }
  return `${when} 到${l.from}接${who || "人"}回${l.to}`;
}

/** 一趟的代號（網址帶這個直接打開那一趟） */
export function legKey(l: Pick<DriverLeg, "eventId" | "kind">): string {
  return `${l.eventId}-${l.kind}`;
}
