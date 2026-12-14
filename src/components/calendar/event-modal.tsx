"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useForm, Controller } from "react-hook-form";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Star, Mic, AlertTriangle, History, Info, Loader2, Plus, X, ChevronUp, Square } from "lucide-react";
import { useSpeech } from "@/lib/voice/use-speech";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Calendar } from "@/components/ui/calendar";
import { zhTW } from "react-day-picker/locale";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ContactMultiSelect } from "./contact-multi-select";
import { TagInput } from "./tag-input";
import { TimeDurationField } from "./time-duration-field";
import { CategorySelect } from "./category-select";
import { useAppData } from "@/components/app/app-data";
import { findSpeaker } from "@/lib/speaker";
import { TravelSection, travelFromEvent, type TravelValue } from "./travel-section";
import {
  useEventEditData,
  useContactsBilling,
  useContacts,
  isLegacyPlanId,
  useCategories,
} from "@/lib/client/lookups";
import { usePrepaidAccounts } from "@/lib/client/prepaid";
import { can } from "@/lib/permissions";
import {
  RECURRENCE_OPTIONS,
  RECURRENCE_MAX_MONTHS,
  FINANCE_DIRECTIONS,
  WEEKDAY_CHIPS,
  PAYMENT_METHODS,
  REMINDER_OPTIONS,
  DEFAULT_REMINDER_MINUTES,
  DEFAULT_REMINDER2_MINUTES,
  PREP_PREFIX,
  type PaymentMethod,
} from "@/lib/constants";
import {
  createEventAction,
  updateEventAction,
  deleteEventAction,
  previewSchedulerLessonAction,
} from "@/lib/actions/events";
import { utcToTaipeiWall, taipeiWallToUtcISO, twd } from "@/lib/date";
import { addMinutesToWall, wallWeekday, diffMinutes } from "@/lib/wall-time";
import { fetchEventsInRange, useSeriesStarts, type CalEvent } from "@/lib/client/events";
import type { AccessibleCalendar } from "@/types/domain";
import { ConflictPrompt } from "./conflict-prompt";
import { generateDates, occurrenceDates } from "@/lib/recurrence";
import { applySubjectTitle, stripSubjectSuffix } from "@/lib/subject-title";
import { eventSentence } from "@/lib/event-summary";
import {
  extraLabel,
  isMonthlyPlan,
  pickPlan,
  planAmount,
  quoteLesson,
  type LessonMode,
  planSummary,
  splitAmount,
  looksNonLesson,
  type RatePlan,
} from "@/lib/rate-plans";
import { cn } from "@/lib/utils";
import {
  DRIVER_TRIPS,
  DRIVER_PICKUP_OPTIONS,
  DEFAULT_PICKUP_MINUTES,
  DEFAULT_PICKUP_PLACE,
  driverLegs,
  legForwardText,
  legLine,
  type DriverTrip,
} from "@/lib/driver";
import { RulesBox } from "./teacher-rules";

interface FormValues {
  calendarId: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  startWall: string;
  endWall: string;
  isImportant: boolean;
  recurrence: "none" | "daily" | "weekly" | "biweekly" | "monthly" | "dates";
  recurrenceUntil: string;
  recurrenceWeekdays: number[];
  /** 指定日期（多選）：開始日以外的其他日期 yyyy-MM-dd */
  recurrenceDates: string[];
  reminderMinutes: number | null;
  /** 再提醒一次（例如 1 天前） */
  reminder2Minutes: number | null;
  scope: "this" | "following";
  subjectIds: string[];
  participantIds: string[];
  /** 標題後面加「-主角名」（取消＝只留原標題，如「0730小游」） */
  suffixSubjects: boolean;
  tagNames: string[];
  financeEnabled: boolean;
  financeDirection: "expense" | "income";
  financeAmount: string;
  financeCategory: string;
  financeCategoryId: string | null;
  financePaymentMethod: PaymentMethod | "";
  financePrepaidAccountId: string | null;
  financeSettled: boolean;
  /** 收費方案（1對1／1對2…）；老師沒設方案時為 null */
  financePlanId: string | null;
  /** 上課方式（主角兩位以上才有意義）：一起上（1對N）或各別上（各 1對1、時間平分）——Phoenix 12/2 */
  lessonMode: LessonMode;
  /** 司機接送 */
  driverEnabled: boolean;
  driverTrip: DriverTrip;
  driverPickupMinutes: number;
  driverPickupLocation: string;
  /** 回程送到哪；空白＝家 */
  driverDropoffLocation: string;
  driverNote: string;
  /** 編輯重複行程：延長重複到哪天（空＝不延長） */
  extendUntil: string;
  /** 編輯每週重複行程：從這筆起改成每週幾（如週二→週二、四） */
  seriesWeekdays: number[];
}

function plusMonths(dateStr: string, m: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + m);
  return d.toISOString().slice(0, 10);
}

/** 建立新行程時可預先帶入的欄位（供語音新增等情境）。 */
export interface EventDraft {
  calendarId?: string;
  title?: string;
  /** 說明（提議行程的備註，0030） */
  description?: string;
  location?: string;
  allDay?: boolean;
  startWall?: string;
  endWall?: string;
  isImportant?: boolean;
  subjectIds?: string[];
  participantIds?: string[];
  tagNames?: string[];
  needsDriver?: boolean;
  recurrence?: FormValues["recurrence"];
  recurrenceWeekdays?: number[];
  recurrenceUntil?: string;
  recurrenceDates?: string[];
  /** 編輯模式（語音修改）：重複行程預設的套用範圍 */
  scope?: "this" | "following";
  /** 語音判斷這是不是上課；false（談話、開會…）→ 不自動帶上課費 */
  isLesson?: boolean;
  /** 語音解析結果的說明（原句與提示），顯示在表單頂端供確認 */
  voice?: VoiceHints;
}

/** 語音解析提示：待確認／依過去紀錄帶入／假設 */
export interface VoiceHints {
  transcript: string;
  warnings: string[];
  fromHabit: string[];
  assumptions: string[];
  /** 一句話拆成多筆時：目前第幾筆／共幾筆 */
  position?: { index: number; total: number };
  /** 用語音回答助理的問題：送出回答與表單現值，成功回 null、失敗回錯誤訊息 */
  onAnswer?: (answer: string, current: Record<string, unknown>) => Promise<string | null>;
}

export function EventModal({
  open,
  onOpenChange,
  mode,
  event,
  defaultCalendarId,
  defaultStartWall,
  draft,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  event?: CalEvent;
  defaultCalendarId?: string;
  defaultStartWall?: string;
  /** create 模式下預先帶入的欄位（語音解析結果）。 */
  draft?: EventDraft;
  /** 存檔成功；帶行程開始日（台北 yyyy-MM-dd），語音流程用來跳到那天 */
  onSaved?: (dateStr?: string) => void;
}) {
  const { calendars, ownedCalendars, sharedCalendars, calendarById, me } = useAppData();
  // 車程估算與「該出門了」（0027）；不放進 react-hook-form，值是整包估算結果
  const [travel, setTravelState] = useState<TravelValue | null>(null);
  const travelTouchedRef = useRef(false);
  /** 司機區塊「用地圖估算」：+1 就叫車程區塊估一次 */
  const [travelSignal, setTravelSignal] = useState(0);
  const setTravel = (v: TravelValue | null) => setTravelState(v);
  const changeTravel = (v: TravelValue | null) => {
    travelTouchedRef.current = true;
    setTravelState(v);
  };
  const editableCalendars = [...ownedCalendars, ...sharedCalendars].filter((c) =>
    can.editEvents(c.effectiveRole),
  );
  // 代登行程（0046）：幫別人 key 的分類排前面、新增時預設選它
  //（同事 12/14：選了自己帳號的「公事」，以為是老闆的「公司」，老闆那邊看不到）
  const keyerCalendars = editableCalendars.filter((c) => c.effectiveRole === "keyer");
  const router = useRouter();
  const qc = useQueryClient();
  const [pending, startTransition] = useTransition();
  /** 儲存前偵測到的同時段行程；有值時表單換成衝突面板 */
  const [conflictList, setConflictList] = useState<CalEvent[] | null>(null);
  const [checking, setChecking] = useState(false);
  const pendingValues = useRef<FormValues | null>(null);
  /** 使用者手動改過金額 → 不再自動覆蓋，改顯示［套用］ */
  const amountTouchedRef = useRef(false);
  /** 使用者手動選過方案 → 改主角人數時不自動換方案 */
  const planManualRef = useRef(false);
  /** 上一次處理過的收費老師（偵測換老師） */
  const billingContactRef = useRef<string | null>(null);
  /** 已套用過「排行程預設」的人物（每位只套一次） */
  const templateRef = useRef<string | null>(null);
  /** 不是上課而沒有自動帶入上課費時的說明（顯示在財務區） */
  const [feeSkipNote, setFeeSkipNote] = useState<string | null>(null);
  /** 語音帶入時先只看一句話摘要，全部欄位收起來；要改再展開 */
  const isVoiceDraft = mode === "create" && !!draft?.voice;
  const [detailsOpen, setDetailsOpen] = useState(!isVoiceDraft);

  const editData = useEventEditData(mode === "edit" && open ? (event?.id ?? null) : null);

  const defaultStart = defaultStartWall ?? nowWall();
  const isRecurringEdit = mode === "edit" && !!event?.recurrence_group_id;

  const { register, handleSubmit, control, watch, reset, setValue, getValues, formState } =
    useForm<FormValues>({
      defaultValues: buildDefaults(),
    });
  const contactsBilling = useContactsBilling();
  const { data: allContacts = [] } = useContacts();
  /** 使用者手動改過主角 → 換分類時不再自動帶入 */
  const subjectsTouchedRef = useRef(false);
  /** 這次打開後使用者自己改過主角（編輯時換分類要不要跟著帶主角用） */
  const subjectsPickedRef = useRef(false);
  /** 編輯時打開那一刻的分類：之後換了分類才跟著帶主角 */
  const openedCalendarRef = useRef<string | null>(null);
  /** 使用者手動改過提醒 → 切整日時不再自動改 */
  const reminderTouchedRef = useRef(false);

  function buildDefaults(): FormValues {
    const start = draft?.startWall ?? defaultStart;
    return {
      calendarId:
        draft?.calendarId ?? defaultCalendarId ?? keyerCalendars[0]?.id ?? editableCalendars[0]?.id ?? "",
      title: draft?.title ?? "",
      description: draft?.description ?? "",
      location: draft?.location ?? "",
      allDay: draft?.allDay ?? false,
      startWall: start,
      endWall: draft?.endWall ?? addMinutesToWall(start, 60),
      isImportant: draft?.isImportant ?? false,
      recurrence: draft?.recurrence ?? "none",
      recurrenceUntil: draft?.recurrenceUntil ?? "",
      recurrenceWeekdays: draft?.recurrenceWeekdays?.length
        ? draft.recurrenceWeekdays
        : [wallWeekday(start)],
      recurrenceDates: draft?.recurrenceDates ?? [],
      reminderMinutes: DEFAULT_REMINDER_MINUTES,
      reminder2Minutes: DEFAULT_REMINDER2_MINUTES,
      scope: "this",
      subjectIds: draft?.subjectIds ?? [],
      participantIds: draft?.participantIds ?? [],
      suffixSubjects: true,
      tagNames: draft?.tagNames ?? [],
      financeEnabled: false,
      financeDirection: "expense",
      financeAmount: "",
      financeCategory: "",
      financeCategoryId: null,
      financePaymentMethod: "",
      financePrepaidAccountId: null,
      financeSettled: false,
      financePlanId: null,
      lessonMode: "together",
      driverEnabled: draft?.needsDriver ?? false,
      driverTrip: "round",
      driverPickupMinutes: DEFAULT_PICKUP_MINUTES,
      driverPickupLocation: "",
      driverDropoffLocation: "",
      driverNote: "",
      extendUntil: "",
      seriesWeekdays: [],
    };
  }

  // 開啟時載入初始值
  useEffect(() => {
    if (!open) return;
    setConflictList(null);
    pendingValues.current = null;
    amountTouchedRef.current = false;
    reminderTouchedRef.current = false;
    planManualRef.current = false;
    billingContactRef.current = null;
    templateRef.current = null;
    setFeeSkipNote(null);
    setDetailsOpen(!(mode === "create" && !!draft?.voice));
    travelTouchedRef.current = false;
    setTravel(
      mode === "edit" && event
        ? travelFromEvent(event.travel, event.location ?? "", utcToTaipeiWall(event.starts_at))
        : null,
    );
    // 語音已判斷出主角時以語音為準；編輯舊行程不自動改
    subjectsTouchedRef.current = mode === "edit" || !!draft?.subjectIds?.length;
    subjectsPickedRef.current = false;
    openedCalendarRef.current = mode === "edit" && event ? event.calendar_id : null;
    if (mode === "edit" && event) {
      // 語音修改：draft 帶著要改的欄位（新時間、地點…），其餘照原本
      reset({
        calendarId: event.calendar_id,
        title: draft?.title ?? event.title,
        description: event.description ?? "",
        location: draft?.location ?? event.location ?? "",
        allDay: event.all_day,
        startWall: draft?.startWall ?? utcToTaipeiWall(event.starts_at),
        endWall: draft?.endWall ?? utcToTaipeiWall(event.ends_at),
        isImportant: event.is_important,
        // 單筆行程編輯時也能改成重複（Peggy 回饋：編輯時重複欄位不見了）
        recurrence: "none",
        recurrenceUntil: "",
        recurrenceWeekdays: [wallWeekday(utcToTaipeiWall(event.starts_at))],
        recurrenceDates: [],
        reminderMinutes: event.reminder_minutes ?? null,
        reminder2Minutes: event.reminder2_minutes ?? null,
        scope: draft?.scope ?? "this",
        subjectIds: [],
        participantIds: [],
        suffixSubjects: true,
        tagNames: event.tagNames,
        financeEnabled: false,
        financeDirection: "expense",
        financeAmount: "",
        financeCategory: "",
        financeCategoryId: null,
        financePaymentMethod: "",
        financePrepaidAccountId: null,
        financeSettled: false,
        financePlanId: null,
        lessonMode: event.lessonMode === "separate" ? "separate" : "together",
        driverEnabled: !!event.driver,
        driverTrip: event.driver?.trip ?? "round",
        driverPickupMinutes: event.driver?.pickupMinutes ?? DEFAULT_PICKUP_MINUTES,
        driverPickupLocation: event.driver?.pickupLocation ?? "",
        driverDropoffLocation: event.driver?.dropoffLocation ?? "",
        driverNote: event.driver?.note ?? "",
        extendUntil: "",
        seriesWeekdays: [],
      });
    } else {
      reset(buildDefaults());
    }
    // draft：語音追問回答後會換一份新的 draft，要重新帶入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, event?.id, mode, draft]);

  // 編輯：帶入既有人物與財務
  useEffect(() => {
    if (mode !== "edit" || !editData.data) return;
    setValue("subjectIds", editData.data.subjectIds);
    setValue("participantIds", editData.data.participantIds);
    // 有主角但標題沒有「-主角名」＝之前刻意拿掉，維持不加
    if (event && allContacts.length) {
      const names = editData.data.subjectIds
        .map((id) => allContacts.find((c) => c.id === id))
        .filter((c) => c && !c.is_self)
        .map((c) => c!.name);
      const family = allContacts.filter((c) => c.is_family).map((c) => c.name);
      setValue(
        "suffixSubjects",
        names.length === 0 || stripSubjectSuffix(event.title, family) !== event.title,
      );
    }
    if (editData.data.finance) {
      setValue("financeEnabled", true);
      setValue("financeDirection", editData.data.finance.direction);
      setValue("financeAmount", String(editData.data.finance.amount));
      setValue("financeCategory", editData.data.finance.category_label ?? "");
      setValue("financeCategoryId", editData.data.finance.category_id ?? null);
      setValue(
        "financePaymentMethod",
        editData.data.finance.payment_method ?? "",
      );
      setValue(
        "financePrepaidAccountId",
        editData.data.finance.prepaid_account_id ?? null,
      );
      setValue("financeSettled", editData.data.finance.is_settled);
      // 既有金額是使用者當時確認過的，不自動覆蓋；改了人數／時長只會出現［套用］提示
      amountTouchedRef.current = true;
      const planId = editData.data.finance.rate_plan_id ?? null;
      setValue("financePlanId", planId);
      planManualRef.current = !!planId;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editData.data, allContacts.length]);

  const allDay = watch("allDay");
  const recurrence = watch("recurrence");
  const calendarId = watch("calendarId");

  // 依分類名稱自動帶入主角：「哥哥+妹妹」→ 哥哥、妹妹（名稱含家人名字者）
  const inferredSubjects = useMemo(() => {
    const calName = calendarById.get(calendarId)?.name ?? "";
    return allContacts
      .filter((c) => c.is_family && c.name && calName.includes(c.name))
      .map((c) => c.id);
  }, [calendarId, calendarById, allContacts]);
  // 豪哥用自己帳號新增：分類名稱沒帶出主角時，預設是他自己而不是老闆（沒主角＝本人＝Peggy）
  const speaker = useMemo(() => findSpeaker(allContacts, me.displayName), [allContacts, me.displayName]);
  // 新增時預設 2 小時前＋1 天前提醒；整日行程改為不提醒（否則前一晚會跳通知）
  useEffect(() => {
    if (!open || mode !== "create" || reminderTouchedRef.current) return;
    setValue("reminderMinutes", allDay ? null : DEFAULT_REMINDER_MINUTES);
    setValue("reminder2Minutes", allDay ? null : DEFAULT_REMINDER2_MINUTES);
  }, [open, mode, allDay, setValue]);
  const [autoSubjectNote, setAutoSubjectNote] = useState<string | null>(null);
  // 主角跟分類名稱一致時收成一行字，不用再選（煒喻 19-2：分類已經寫了是誰的行程）
  const [subjectExpanded, setSubjectExpanded] = useState(false);
  useEffect(() => {
    if (open) setSubjectExpanded(false);
  }, [open]);
  const subjectIdsNow = watch("subjectIds") ?? [];
  const subjectCollapsed =
    !subjectExpanded &&
    inferredSubjects.length > 0 &&
    subjectIdsNow.length === inferredSubjects.length &&
    inferredSubjects.every((id) => subjectIdsNow.includes(id));
  useEffect(() => {
    if (!open || mode !== "create" || subjectsTouchedRef.current) return;
    if (!inferredSubjects.length && speaker) {
      setValue("subjectIds", [speaker.id]);
      setAutoSubjectNote(`主角先帶「${speaker.name}」（你自己）；是別人的行程請改主角。`);
      return;
    }
    setValue("subjectIds", inferredSubjects);
    const calName = calendarById.get(calendarId)?.name;
    setAutoSubjectNote(
      inferredSubjects.length && calName
        ? `已依分類「${calName}」帶入主角；只有其中一人參加時，把另一位拿掉即可。`
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, inferredSubjects.join(","), speaker?.id]);

  // 編輯時換了分類（例：妹妹 → 哥哥+妹妹）：主角跟著新分類帶入，標題的「-主角名」存檔時也會跟著改
  // （Phoenix 11/19：選錯人後改分類，主角和標題都沒更新，只好刪掉重建）。自己動過主角就不蓋掉。
  useEffect(() => {
    if (!open || mode !== "edit" || subjectsPickedRef.current) return;
    if (!openedCalendarRef.current || calendarId === openedCalendarRef.current) return;
    if (!inferredSubjects.length) return;
    setValue("subjectIds", inferredSubjects);
    const calName = calendarById.get(calendarId)?.name;
    setAutoSubjectNote(calName ? `已依新分類「${calName}」改主角；只有其中一人參加時，把另一位拿掉即可。` : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, calendarId, inferredSubjects.join(",")]);
  const startWall = watch("startWall");
  const endWall = watch("endWall");
  // 財務相關（自動帶入、預繳扣抵）一律看「相關人物」＝收費老師
  const participantIds = watch("participantIds");

  const canFinance = useMemo(() => {
    const cal = calendarById.get(calendarId);
    return cal ? can.viewFinance(cal.effectiveRole) : false;
  }, [calendarId, calendarById]);

  const categories = useCategories();
  const prepaid = usePrepaidAccounts({ activeOnly: true });

  // 家庭老師（分享身分「老師」）看不到金額：改顯示這堂會記成哪位老師、1對1 還是 1對2，
  // 費用由伺服器代記到家長帳下（Elsa 11/17：要讓家庭老師註明是哪位老師、一對一或一對二）
  const isSchedulerCal = calendarById.get(calendarId)?.effectiveRole === "scheduler";
  const watchedTitle = watch("title");
  const watchedAllDay = watch("allDay");
  const [lessonPreview, setLessonPreview] = useState<
    { teacher: string; label: string } | null | "loading"
  >(null);
  useEffect(() => {
    if (!open || !isSchedulerCal || participantIds.length === 0) {
      setLessonPreview(null);
      return;
    }
    let alive = true;
    setLessonPreview("loading");
    const t = setTimeout(async () => {
      const res = await previewSchedulerLessonAction({
        calendarId,
        participantIds,
        subjectIds: getValues("subjectIds"),
        title: watchedTitle ?? "",
        allDay: !!watchedAllDay,
        lessonMode: getValues("lessonMode"),
      });
      if (alive) setLessonPreview(res.ok ? res.data : null);
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isSchedulerCal, calendarId, participantIds.join(","), watch("subjectIds").join(","), watchedTitle, watchedAllDay, watch("lessonMode")]);

  // 收費老師：相關人物中（依選取順序）第一位有收費方案者
  const billingContact =
    participantIds
      .map((id) => (contactsBilling.data ?? []).find((b) => b.id === id))
      .find((b) => b && b.plans.length > 0) ?? null;
  const plans = billingContact?.plans ?? [];
  const subjectIds = watch("subjectIds");
  const financePlanId = watch("financePlanId");
  const selectedPlan = plans.find((p) => p.id === financePlanId) ?? null;
  const durationMin = Math.max(diffMinutes(startWall, endWall), 0);
  // 各別上（主角兩位以上）：每位小孩各自的方案、時間平分加總，交通費只算一次
  const lessonMode = watch("lessonMode");
  const separateQuote =
    lessonMode === "separate" && subjectIds.length > 1
      ? quoteLesson(plans, subjectIds, durationMin, "separate")
      : null;
  const suggestedAmount = separateQuote
    ? separateQuote.amount
    : selectedPlan
      ? planAmount(selectedPlan, durationMin)
      : null;
  const maxHeadcount = plans.reduce((m, p) => Math.max(m, p.headcount), 0);
  // 這次編輯改了時長或上課形式 → 金額要重算（Peggy 回饋：灰字提示很容易沒看到）
  const origDuration = event
    ? diffMinutes(utcToTaipeiWall(event.starts_at), utcToTaipeiWall(event.ends_at))
    : null;
  const priceInputsChanged =
    mode === "create" ||
    durationMin !== origDuration ||
    (!!editData.data?.finance && financePlanId !== (editData.data.finance.rate_plan_id ?? null));

  // 編輯重複行程：系列共幾次、到哪天，可延長
  const series = useSeriesStarts(isRecurringEdit && open ? (event?.recurrence_group_id ?? null) : null);
  const seriesDates = (series.data ?? []).map((iso) => utcToTaipeiWall(iso).slice(0, 10));
  const seriesLast = seriesDates.at(-1) ?? null;
  const seriesRule = (event?.recurrence_rule ?? null) as
    | "daily"
    | "weekly"
    | "biweekly"
    | "monthly"
    | null;
  /** 這筆的原本日期：改重複只動這天之後的筆（點開的這筆不刪） */
  const eventDate = event ? utcToTaipeiWall(event.starts_at).slice(0, 10) : null;
  /** 系列從這筆起出現過的星期（每週二、四） */
  const seriesWeekdaysNow = [
    ...new Set(
      seriesDates.filter((d) => !eventDate || d >= eventDate).map((d) => wallWeekday(`${d}T12:00`)),
    ),
  ].sort();
  // 「重複到」預先帶系列最後一天、星期帶目前的：往後改＝延長、往前改＝縮短、星期可加減
  useEffect(() => {
    if (!open || !seriesLast) return;
    if (!getValues("extendUntil")) setValue("extendUntil", seriesLast);
    if (!getValues("seriesWeekdays").length) setValue("seriesWeekdays", seriesWeekdaysNow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seriesLast]);

  /** 每週系列：從這筆起照選的星期排到「重複到」那天，應有的日期 */
  function weeklyTargetOf(v: FormValues): string[] | null {
    if (seriesRule !== "weekly" || !eventDate || !seriesLast || !v.seriesWeekdays.length) return null;
    // 星期沒動就不重排：個別挪過日子的那幾筆，單純存檔不能被當成多的刪掉
    if ([...v.seriesWeekdays].sort().join() === seriesWeekdaysNow.join()) return null;
    return generateDates(eventDate, "weekly", v.extendUntil || seriesLast, v.seriesWeekdays);
  }

  /** 改重複要刪的日期：「重複到」改早、或每週取消了某個星期（點開的這筆不刪） */
  function removeDatesOf(v: FormValues): string[] {
    if (!isRecurringEdit || !seriesLast || !eventDate) return [];
    const after = seriesDates.filter((d) => d > eventDate);
    const target = weeklyTargetOf(v);
    if (target) {
      const keep = new Set(target);
      return after.filter((d) => !keep.has(d));
    }
    const until = v.extendUntil;
    if (!until || until >= seriesLast || until < eventDate) return [];
    return after.filter((d) => d > until);
  }

  /** 存檔時要多建的日期：單筆改成重複，或延長重複系列 */
  function addDatesOf(v: FormValues): string[] {
    const start = v.startWall.slice(0, 10);
    if (mode !== "edit") return [];
    if (!isRecurringEdit) {
      if (v.recurrence === "none") return [];
      return occurrenceDates({
        startDate: start,
        recurrence: v.recurrence,
        until: v.recurrenceUntil || null,
        weekdays: v.recurrence === "weekly" ? v.recurrenceWeekdays : null,
        dates: v.recurrenceDates,
      }).filter((d) => d !== start);
    }
    // 每週：照選的星期補齊缺的日期（週二→週二、四：之後每個週四都新增）
    const target = weeklyTargetOf(v);
    if (target) {
      const have = new Set(seriesDates);
      return target.filter((d) => d !== eventDate && !have.has(d));
    }
    if (!seriesRule || !seriesLast || !v.extendUntil || v.extendUntil <= seriesLast) return [];
    return generateDates(seriesLast, seriesRule, v.extendUntil).filter((d) => d > seriesLast);
  }

  const financePaymentMethod = watch("financePaymentMethod");
  const usesPrepaid =
    financePaymentMethod === "prepaid_deduct" ||
    financePaymentMethod === "prepaid_term";
  // 可扣抵帳戶：屬於收費老師或通用（未指定老師）者
  const firstContactId = billingContact?.id ?? participantIds[0] ?? null;
  const prepaidChoices = (prepaid.data ?? []).filter(
    (a) =>
      !a.contact_id ||
      a.contact_id === firstContactId ||
      a.id === watch("financePrepaidAccountId"),
  );

  // 排行程預設：相關人物中第一位有設預設分類／標籤的人（回饋 23：采婕＝哥哥+妹妹、家教）
  const templateContact =
    participantIds
      .map((id) => (contactsBilling.data ?? []).find((b) => b.id === id))
      .find((b) => b && (b.default_calendar_id || b.default_tag_names.length > 0)) ?? null;
  const templateCalendar =
    templateContact?.default_calendar_id &&
    editableCalendars.some((c) => c.id === templateContact.default_calendar_id)
      ? templateContact.default_calendar_id
      : null;
  useEffect(() => {
    if (!open || mode !== "create" || !templateContact) return;
    if (templateRef.current === templateContact.id) return;
    templateRef.current = templateContact.id;
    if (templateCalendar) setValue("calendarId", templateCalendar);
    const tags = getValues("tagNames");
    const add = templateContact.default_tag_names.filter((t) => !tags.includes(t));
    if (add.length) setValue("tagNames", [...tags, ...add]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, templateContact?.id]);

  // 選到「有收費方案」的老師 → 帶入財務預設（類別/方向/付款方式）。
  // 每位老師只套用一次；使用者已自行輸入金額時不覆蓋。
  useEffect(() => {
    if (!canFinance) return;
    const c = billingContact;
    const prev = billingContactRef.current;
    if (!c || c.id === prev) return;
    billingContactRef.current = c.id;
    // 從 A 老師換成 B 老師：方案要重挑
    if (prev) planManualRef.current = false;
    if (getValues("financeEnabled") && getValues("financeAmount")) {
      if (!prev) amountTouchedRef.current = true;
      return;
    }
    amountTouchedRef.current = false;
    // 談話、開會等不是上課：預設值照帶，但財務先不打開（要算錢再手動打開）
    const nonLesson =
      mode === "create" && (draft?.isLesson === false || looksNonLesson(getValues("title")));
    setFeeSkipNote(
      nonLesson
        ? `這看起來不是上課，沒有自動算 ${c.name} 的上課費；如果要記這筆費用（例如算在上班時間的行政工作），把財務打開即可。`
        : null,
    );
    setValue("financeEnabled", !nonLesson);
    setValue("financeDirection", c.default_direction ?? "expense");
    if (c.default_category_id) {
      setValue("financeCategoryId", c.default_category_id);
      const name = (categories.data ?? []).find(
        (cat) => cat.id === c.default_category_id,
      )?.name;
      if (name) setValue("financeCategory", name);
    }
    const pm = c.default_payment_method ?? "";
    setValue("financePaymentMethod", pm);
    if (pm) {
      const meta = PAYMENT_METHODS.find((p) => p.value === pm);
      if (meta) setValue("financeSettled", meta.defaultSettled);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingContact?.id, canFinance]);

  // 依主角人數自動挑方案（1 位→1對1、2 位→1對2）；手動選過就不動
  useEffect(() => {
    if (!canFinance || plans.length === 0) return;
    const current = plans.find((p) => p.id === getValues("financePlanId"));
    const sids = getValues("subjectIds");
    const separate = getValues("lessonMode") === "separate" && sids.length > 1;
    if (planManualRef.current && current && !separate) return;
    // 各別上：方案記第一位小孩的（快照用）；一起上依人數挑
    const next = separate ? pickPlan(plans, [sids[0]]) : pickPlan(plans, sids);
    if (next && next.id !== current?.id) setValue("financePlanId", next.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingContact?.id, subjectIds.join(","), plans.length, canFinance, lessonMode]);

  // 方案／時長變動、或手動打開財務 → 重算金額（使用者沒手動改過才覆蓋）
  const financeOn = watch("financeEnabled");
  useEffect(() => {
    if (suggestedAmount == null || amountTouchedRef.current) return;
    if (!financeOn) return;
    setValue("financeAmount", String(suggestedAmount));
    // 月薪制：這堂不用另外付錢，直接算已結清（錢在月底的月薪那筆）
    if (isMonthlyPlan(selectedPlan) && !selectedPlan?.extra_fee) setValue("financeSettled", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestedAmount, financeOn]);

  /**
   * 找出與此行程同時段的既有時段行程（全部可存取分類；排除自己與整日行程）。
   * 新增重複／指定日期時，逐一比對每個日期的同一時段。
   */
  async function findConflicts(v: FormValues): Promise<CalEvent[]> {
    if (v.allDay) return [];
    const startIso = taipeiWallToUtcISO(v.startWall);
    const endIso = taipeiWallToUtcISO(v.endWall);
    if (endIso <= startIso) return [];
    const durationMs = +new Date(endIso) - +new Date(startIso);
    const time = v.startWall.slice(11);
    const dates =
      mode === "create"
        ? occurrenceDates({
            startDate: v.startWall.slice(0, 10),
            recurrence: v.recurrence,
            until: v.recurrenceUntil || null,
            weekdays: v.recurrence === "weekly" ? v.recurrenceWeekdays : null,
            dates: v.recurrenceDates,
          })
        : [v.startWall.slice(0, 10), ...addDatesOf(v)];
    const slots = dates.map((ds) => {
      const s = +new Date(taipeiWallToUtcISO(`${ds}T${time}`));
      return [s, s + durationMs] as const;
    });
    const found = await fetchEventsInRange(
      new Date(slots[0][0]).toISOString(),
      new Date(slots[slots.length - 1][1]).toISOString(),
      calendars.map((c) => c.id),
    );
    return found.filter((e) => {
      // 整日、準備事項不佔時段（和月曆上的「N 筆衝突」同一套規則）
      if (e.all_day || e.title.startsWith(PREP_PREFIX) || e.id === event?.id) return false;
      const es = +new Date(e.starts_at);
      const ee = +new Date(e.ends_at);
      return slots.some(([s, en]) => es < en && ee > s);
    });
  }

  /** 一句話描述（時　人　事（地）），給語音快速確認與存好後的確認訊息 */
  function sentenceOf(v: FormValues): string {
    const nameOf = (id: string) => allContacts.find((c) => c.id === id)?.name;
    return eventSentence({
      title: v.title,
      startWall: v.startWall,
      endWall: v.endWall,
      allDay: v.allDay,
      recurrence: mode === "create" ? v.recurrence : "none",
      weekdays: v.recurrenceWeekdays,
      until: v.recurrenceUntil || null,
      dates:
        mode === "create" && v.recurrence !== "none"
          ? occurrenceDates({
              startDate: v.startWall.slice(0, 10),
              recurrence: v.recurrence,
              until: v.recurrenceUntil || null,
              weekdays: v.recurrence === "weekly" ? v.recurrenceWeekdays : null,
              dates: v.recurrenceDates,
            })
          : undefined,
      subjects: v.subjectIds.map(nameOf).filter((n): n is string => !!n),
      selfName: allContacts.find((c) => c.is_self)?.name ?? null,
      participants: v.participantIds.map(nameOf).filter((n): n is string => !!n),
      location: v.location,
    });
  }

  const onSubmit = handleSubmit(async (v) => {
    if (v.endWall < v.startWall) {
      toast.error("結束時間不可早於開始時間");
      return;
    }
    // 存檔前檢查（Elsa 12/4：勾了司機卻漏填地點，到司機頁才發現）：多站路線寫在備註也算
    if (v.driverEnabled && !v.location.trim() && !v.driverNote.trim()) {
      toast.error("需要司機接送，但「地點」沒填，司機不知道要去哪", {
        description: "請填地點；路線有好幾站的話，寫在「給司機的備註」也可以。",
      });
      document.getElementById("ev-location")?.focus();
      return;
    }
    setChecking(true);
    let found: CalEvent[] = [];
    try {
      found = await findConflicts(v);
    } catch {
      // 查詢失敗不擋儲存，只是少了提醒
    } finally {
      setChecking(false);
    }
    if (found.length > 0) {
      pendingValues.current = v;
      setConflictList(found);
      return;
    }
    save(v, []);
  }, () => setDetailsOpen(true));

  /** 實際儲存；成功後刪除使用者在衝突面板勾選的舊行程 */
  function save(v: FormValues, deleteIds: string[]) {
    const driver = v.driverEnabled
      ? {
          trip: v.driverTrip,
          pickupMinutes: v.driverPickupMinutes,
          // 只有回程沒有上車地點、只有去程沒有回程地點
          pickupLocation: v.driverTrip !== "from" ? v.driverPickupLocation.trim() || null : null,
          dropoffLocation: v.driverTrip !== "to" ? v.driverDropoffLocation.trim() || null : null,
          note: v.driverNote.trim() || null,
        }
      : null;
    const addDates = addDatesOf(v);
    // 車程：沒估算過也沒動＝不送（0027 未套用時不會因此出警告）；整日行程不提醒出門
    const travelPayload =
      travel && !v.allDay
        ? {
            minutes: travel.minutes,
            origin: travel.origin,
            leaveMinutes: travel.prep == null ? null : travel.minutes + travel.prep,
          }
        : travelTouchedRef.current || (mode === "edit" && event?.travel)
          ? null
          : undefined;
    const pmMeta = PAYMENT_METHODS.find(
      (p) => p.value === v.financePaymentMethod,
    );
    const usesPrepaidMethod = pmMeta?.usesPrepaid ?? false;
    const prepaidAccountId = usesPrepaidMethod ? v.financePrepaidAccountId : null;
    // 月薪制的課金額為 0 仍要記一筆，報表才數得到堂數
    const salaried = isMonthlyPlan(selectedPlan);
    const finance =
      v.financeEnabled && canFinance && (Number(v.financeAmount) > 0 || salaried)
        ? {
            direction: v.financeDirection,
            amount: Math.round(Number(v.financeAmount)),
            categoryLabel: v.financeCategory || null,
            categoryId: v.financeCategoryId,
            paymentMethod: v.financePaymentMethod || null,
            prepaidAccountId,
            // 有實際扣抵帳戶才算「已由預繳支付」，否則當一般支出計入
            coveredByPrepaid: usesPrepaidMethod && !!prepaidAccountId,
            isSettled: v.financeSettled,
            contactId: billingContact?.id ?? null,
            // 方案快照：舊費率暫代的方案（未套 0008）沒有真正 id，只存名稱
            ratePlanId:
              selectedPlan && !isLegacyPlanId(selectedPlan.id) ? selectedPlan.id : null,
            lessonLabel: separateQuote?.label ?? selectedPlan?.label ?? null,
            headcount: separateQuote?.headcount ?? selectedPlan?.headcount ?? null,
            learnerCount: v.subjectIds.length > 0 ? v.subjectIds.length : null,
            salaried,
            extraFee: selectedPlan?.extra_fee || null,
            extraLabel: selectedPlan?.extra_fee ? extraLabel(selectedPlan) : null,
          }
        : null;

    startTransition(async () => {
      const res =
        mode === "create"
          ? await createEventAction({
              calendarId: v.calendarId,
              title: v.title,
              description: v.description || null,
              location: v.location || null,
              allDay: v.allDay,
              startWall: v.startWall,
              endWall: v.endWall,
              isImportant: v.isImportant,
              recurrence: v.recurrence,
              recurrenceUntil:
                v.recurrence === "none" || v.recurrence === "dates" ? null : v.recurrenceUntil || null,
              dates: v.recurrence === "dates" ? v.recurrenceDates : null,
              weekdays:
                v.recurrence === "weekly" && v.recurrenceWeekdays.length
                  ? v.recurrenceWeekdays
                  : null,
              reminderMinutes: v.reminderMinutes,
              reminder2Minutes: v.reminder2Minutes,
              subjectIds: v.subjectIds,
              participantIds: v.participantIds,
              suffixSubjects: v.suffixSubjects,
              tagNames: v.tagNames,
              finance,
              driver,
              travel: travelPayload,
              lessonMode: v.subjectIds.length > 1 ? v.lessonMode : "together",
            })
          : await updateEventAction({
              id: event!.id,
              calendarId: v.calendarId,
              title: v.title,
              description: v.description || null,
              location: v.location || null,
              allDay: v.allDay,
              startWall: v.startWall,
              endWall: v.endWall,
              isImportant: v.isImportant,
              reminderMinutes: v.reminderMinutes,
              reminder2Minutes: v.reminder2Minutes,
              scope: v.scope,
              subjectIds: v.subjectIds,
              participantIds: v.participantIds,
              suffixSubjects: v.suffixSubjects,
              tagNames: v.tagNames,
              finance,
              driver,
              travel: travelPayload,
              lessonMode: v.subjectIds.length > 1 ? v.lessonMode : "together",
              addDates,
              removeDates: removeDatesOf(v),
              recurrenceRule:
                !isRecurringEdit && v.recurrence !== "none" && v.recurrence !== "dates"
                  ? v.recurrence
                  : null,
            });

      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      // 部分設定沒存到（如資料庫未更新）：明確提醒，不要讓人以為都存好了
      if (res.data?.warning) toast.warning(res.data.warning, { id: res.data.warning, duration: 10000 });
      let deleted = 0;
      for (const id of deleteIds) {
        const r = await deleteEventAction(id, "this");
        if (r.ok) deleted++;
      }
      const added = mode === "edit" && res.data && "added" in res.data ? (res.data.added ?? 0) : 0;
      const removed =
        mode === "edit" && res.data && "removed" in res.data ? (res.data.removed ?? 0) : 0;
      const base =
        mode === "create"
          ? "已新增行程"
          : [
              "已更新行程",
              added ? `新增 ${added} 筆重複` : "",
              removed ? `刪除之後 ${removed} 筆重複` : "",
            ]
              .filter(Boolean)
              .join("，");
      // 一句話把人事時地念一次，讓輸入的人（或第二個人）一眼核對
      const sentence = sentenceOf(v);
      const confirm = {
        description: sentence,
        duration: 12000,
        closeButton: true,
        action: { label: "新增紀錄", onClick: () => router.push("/recent") },
      };
      if (deleteIds.length === 0) toast.success(base, confirm);
      else if (deleted === deleteIds.length)
        toast.success(`${base}，並刪除 ${deleted} 筆舊行程`, confirm);
      else toast.error(`${base}，但有 ${deleteIds.length - deleted} 筆舊行程刪除失敗，請手動處理`);
      await qc.invalidateQueries({ queryKey: ["events"] });
      onOpenChange(false);
      router.refresh();
      onSaved?.(v.startWall.slice(0, 10));
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
        // 手機上點到外面（或鍵盤／下拉選單邊緣）不要關閉，否則語音帶入的行程全沒了；
        // 要關請按右上角 X 或「取消」
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            {conflictList ? "時間衝突" : mode === "create" ? "新增行程" : "編輯行程"}
          </DialogTitle>
        </DialogHeader>

        {conflictList && (
          <ConflictPrompt
            conflicts={conflictList}
            isEdit={mode === "edit"}
            calendarName={(id) => calendarById.get(id)?.name ?? "（未知分類）"}
            colorOf={(id) => calendarById.get(id)?.color ?? "#64748B"}
            canDelete={(e) => {
              const cal = calendarById.get(e.calendar_id);
              return !!cal && can.editEvents(cal.effectiveRole);
            }}
            pending={pending}
            onBack={() => setConflictList(null)}
            onDiscard={() => onOpenChange(false)}
            onSave={(ids) => pendingValues.current && save(pendingValues.current, ids)}
          />
        )}

        {editableCalendars.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            你沒有可新增行程的分類。
          </p>
        ) : (
          <form onSubmit={onSubmit} className={conflictList ? "hidden" : "space-y-4"}>
            {mode === "create" && draft?.voice && (
              <VoicePanel
                hints={draft.voice}
                summary={sentenceOf(watch())}
                facts={[
                  ...(watch("driverEnabled") ? ["要司機接送"] : []),
                  ...(watch("financeEnabled") && watch("financeAmount")
                    ? [`費用 NT$${Number(watch("financeAmount")).toLocaleString("zh-TW")}`]
                    : []),
                  ...(watch("isImportant") ? ["重點行程"] : []),
                ]}
                detailsOpen={detailsOpen}
                onToggleDetails={() => setDetailsOpen((o) => !o)}
                getCurrent={() => {
                  const v = getValues();
                  return {
                    title: v.title,
                    calendarId: v.calendarId,
                    allDay: v.allDay,
                    startWall: v.startWall,
                    endWall: v.endWall,
                    location: v.location,
                    isImportant: v.isImportant,
                    subjectIds: v.subjectIds,
                    participantIds: v.participantIds,
                    tagNames: v.tagNames,
                    needsDriver: v.driverEnabled,
                    recurrence: v.recurrence,
                    weekdays: v.recurrenceWeekdays,
                    extraDates: v.recurrenceDates,
                  };
                }}
              />
            )}
            {mode === "edit" && draft?.voice && (
              <div className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
                <Mic className="mt-0.5 size-4 shrink-0 text-primary" />
                <div>
                  <div className="text-muted-foreground">「{draft.voice.transcript}」</div>
                  <div className="mt-1 text-xs">已帶入要修改的內容，確認無誤後按「儲存」。</div>
                </div>
              </div>
            )}
            <div className={detailsOpen ? "space-y-4" : "hidden"}>
            {isRecurringEdit && (
              <div className="rounded-lg border bg-muted/40 p-3">
                <Label className="mb-2 block text-xs text-muted-foreground">
                  這是重複行程，變更套用範圍：
                </Label>
                <Controller
                  control={control}
                  name="scope"
                  render={({ field }) => (
                    <div className="flex gap-4 text-sm">
                      {[
                        { v: "this", l: "僅此筆" },
                        { v: "following", l: "此筆與之後全部" },
                      ].map((o) => (
                        <label key={o.v} className="flex items-center gap-1.5">
                          <input
                            type="radio"
                            checked={field.value === o.v}
                            onChange={() => field.onChange(o.v)}
                          />
                          {o.l}
                        </label>
                      ))}
                    </div>
                  )}
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="ev-title">標題</Label>
              <Input
                id="ev-title"
                {...register("title", { required: true })}
                placeholder="例：數學家教課"
                autoFocus
                aria-invalid={!!formState.errors.title}
              />
              <SubjectSuffixToggle
                control={control}
                title={watch("title")}
                subjectNames={subjectIds
                  .map((id) => allContacts.find((c) => c.id === id))
                  .filter((c) => c && !c.is_self)
                  .map((c) => c!.name)}
                familyNames={allContacts.filter((c) => c.is_family).map((c) => c.name)}
              />
            </div>

            <div className="space-y-2">
              <Label>分類</Label>
              <Controller
                control={control}
                name="calendarId"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="選擇分類" />
                    </SelectTrigger>
                    <SelectContent>
                      {keyerCalendars.length > 0
                        ? calendarGroups(editableCalendars).map((g) => (
                            <SelectGroup key={g.label}>
                              <SelectLabel>{g.label}</SelectLabel>
                              {g.items.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  <CalendarOption c={c} />
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ))
                        : editableCalendars.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              <CalendarOption c={c} />
                            </SelectItem>
                          ))}
                    </SelectContent>
                  </Select>
                )}
              />
              {/* 代登的人選到自己帳號的分類：提醒對方看不到 */}
              {keyerCalendars.length > 0 && calendarById.get(calendarId)?.isOwned && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  這是你自己帳號的分類，{keyerCalendars[0].ownerName ?? "對方"}看不到；要幫{keyerCalendars[0].ownerName ?? "對方"}登，請選上面「代登」的分類。
                </p>
              )}
              {/* 防呆：分類跟老師的預設不同（同一位老師分類常選錯） */}
              {templateContact && templateCalendar && calendarId !== templateCalendar && (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-amber-700 dark:text-amber-400">
                  <span>
                    {templateContact.name} 的行程平常用「{calendarById.get(templateCalendar)?.name}」分類
                  </span>
                  <button
                    type="button"
                    className="underline underline-offset-2"
                    onClick={() => setValue("calendarId", templateCalendar)}
                  >
                    改用
                  </button>
                </p>
              )}
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <Label htmlFor="ev-allday">整日行程</Label>
              <Controller
                control={control}
                name="allDay"
                render={({ field }) => (
                  <Switch
                    id="ev-allday"
                    checked={field.value}
                    onCheckedChange={(c) => {
                      field.onChange(c);
                      if (c) {
                        const d = startWall.slice(0, 10);
                        setValue("startWall", `${d}T00:00`);
                        setValue("endWall", `${d}T23:59`);
                      }
                    }}
                  />
                )}
              />
            </div>

            {allDay ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ev-start">開始日期</Label>
                  <Input
                    id="ev-start"
                    type="date"
                    value={startWall.slice(0, 10)}
                    onChange={(e) =>
                      setValue("startWall", `${e.target.value}T00:00`)
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ev-end">結束日期</Label>
                  <Input
                    id="ev-end"
                    type="date"
                    value={endWall.slice(0, 10)}
                    onChange={(e) =>
                      setValue("endWall", `${e.target.value}T23:59`)
                    }
                  />
                </div>
              </div>
            ) : (
              <TimeDurationField
                startWall={startWall}
                endWall={endWall}
                onChange={(s, e) => {
                  setValue("startWall", s);
                  setValue("endWall", e);
                }}
              />
            )}

            <div className="space-y-2">
              <Label htmlFor="ev-location">地點</Label>
              <Input id="ev-location" {...register("location")} placeholder="選填" />
            </div>
            {!allDay && (
              <TravelSection
                location={watch("location") ?? ""}
                startWall={startWall}
                value={travel}
                onChange={changeTravel}
                fixedOrigin={
                  watch("driverEnabled") && watch("driverTrip") !== "from"
                    ? watch("driverPickupLocation").trim() || DEFAULT_PICKUP_PLACE
                    : null
                }
                estimateSignal={travelSignal}
                calendarId={watch("calendarId")}
                onEstimated={(m) => {
                  // 有司機：單程車程跟著估算值（進位到 5 分）
                  if (getValues("driverEnabled")) setValue("driverPickupMinutes", Math.ceil(m / 5) * 5);
                }}
              />
            )}

            {subjectCollapsed && (() => {
              const names = inferredSubjects
                .map((id) => allContacts.find((c) => c.id === id)?.name)
                .filter(Boolean)
                .join("、");
              return (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-muted/40 px-3 py-2 text-sm">
                  <span className="text-muted-foreground">誰的行程：</span>
                  <span className="font-medium">{names}</span>
                  <span className="text-xs text-muted-foreground">（依分類自動帶入，不用再選）</span>
                  <button
                    type="button"
                    className="ml-auto text-xs text-primary underline"
                    onClick={() => setSubjectExpanded(true)}
                  >
                    只有其中一人／要改
                  </button>
                </div>
              );
            })()}
            <div className={cn("space-y-2", subjectCollapsed && "hidden")}>
              <Label>
                誰的行程（主角）
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  本人或哪個小孩
                </span>
              </Label>
              <Controller
                control={control}
                name="subjectIds"
                render={({ field }) => (
                  <ContactMultiSelect
                    value={field.value}
                    onChange={(ids) => {
                      subjectsTouchedRef.current = true;
                      subjectsPickedRef.current = true;
                      field.onChange(ids);
                    }}
                    placeholder="選擇主角…（誰的行程）"
                    preferFamily
                    newIsFamily
                    usageRole="subject"
                  />
                )}
              />
              {autoSubjectNote ? (
                <p className="text-xs text-muted-foreground">{autoSubjectNote}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  分類名稱有人名（如「哥哥+妹妹」）會自動帶入；用來算每個人的空檔、費用分攤與報表。
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>
                相關人物
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  拜訪／參與／對象（老師、客戶…）
                </span>
              </Label>
              <Controller
                control={control}
                name="participantIds"
                render={({ field }) => (
                  <ContactMultiSelect
                    value={field.value}
                    onChange={field.onChange}
                    placeholder="選擇相關人物…"
                    usageRole="participant"
                    // 依目前主角排「常一起的人」：本人→客戶同事、小孩→他的老師
                    context={{
                      subjectIds,
                      label:
                        subjectIds
                          .map((id) => allContacts.find((c) => c.id === id))
                          .filter((c) => c && !c.is_self)
                          .map((c) => c!.name)
                          .join("、") || "本人",
                    }}
                  />
                )}
              />
              {/* 老師的規則（0030）：選到有寫規則的老師就直接看到 */}
              <RulesBox
                items={participantIds
                  .map((id) => allContacts.find((c) => c.id === id))
                  .filter((c) => !!c?.rules?.trim())
                  .map((c) => ({ name: c!.name, rules: c!.rules!.trim() }))}
              />
              {/* 上課方式：主角兩位以上、有選老師才出現（Phoenix 12/2：兩小時內哥哥妹妹各上一小時，不用拆兩個行程） */}
              {subjectIds.length > 1 && participantIds.length > 0 && (
                <Controller
                  control={control}
                  name="lessonMode"
                  render={({ field }) => (
                    <LessonModePicker
                      value={field.value}
                      count={subjectIds.length}
                      minutes={durationMin}
                      onChange={(m) => {
                        // 換上課方式＝要用新算法的價錢
                        amountTouchedRef.current = false;
                        field.onChange(m);
                      }}
                    />
                  )}
                />
              )}
              {isSchedulerCal && (
                <SchedulerLessonNote preview={lessonPreview} hasParticipants={participantIds.length > 0} />
              )}
              {/* 回饋 20：會不會通知對方？能不能在這裡新增？ */}
              <p className="text-xs text-muted-foreground">
                只是記錄是跟誰，不會通知對方。清單裡沒有的人，在選單最下面輸入姓名按「＋」就能新增。
              </p>
            </div>

            <div className="space-y-2">
              <Label>標籤</Label>
              <Controller
                control={control}
                name="tagNames"
                render={({ field }) => (
                  <TagInput value={field.value} onChange={field.onChange} />
                )}
              />
              <p className="text-xs text-muted-foreground">
                用於報表「依標籤」統計次數與花費、搜尋篩選。不要的標籤到{" "}
                {/* 開新分頁，避免離開表單而遺失正在填的行程 */}
                <Link
                  href="/settings/tags"
                  target="_blank"
                  className="underline underline-offset-2"
                >
                  設定 → 標籤管理
                </Link>{" "}
                刪除或合併。
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ev-desc">描述</Label>
              <Textarea id="ev-desc" {...register("description")} rows={2} placeholder="選填" />
            </div>

            <div className="flex items-center justify-between rounded-lg border p-3">
              <Label htmlFor="ev-important" className="flex items-center gap-1.5">
                <Star className="size-4 text-amber-500" />
                重點行程（在總覽放大顯示）
              </Label>
              <Controller
                control={control}
                name="isImportant"
                render={({ field }) => (
                  <Switch
                    id="ev-important"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
            </div>

            {!allDay && (
              <div className="space-y-2">
                <Label>提醒</Label>
                {/* 兩個提醒並排：預設 2 小時前＋1 天前 */}
                <div className="grid grid-cols-2 gap-2">
                  {(["reminderMinutes", "reminder2Minutes"] as const).map((name) => (
                    <Controller
                      key={name}
                      control={control}
                      name={name}
                      render={({ field }) => (
                        <Select
                          value={field.value == null ? "none" : String(field.value)}
                          onValueChange={(v) => {
                            reminderTouchedRef.current = true;
                            field.onChange(v === "none" ? null : Number(v));
                          }}
                        >
                          <SelectTrigger className="w-full" aria-label={name === "reminderMinutes" ? "提醒" : "再提醒一次"}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {REMINDER_OPTIONS.map((o) => (
                              <SelectItem
                                key={o.label}
                                value={o.value == null ? "none" : String(o.value)}
                              >
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  可提前提醒；桌面通知需開啟瀏覽器通知權限，Email 提醒依帳號設定寄送。
                </p>
              </div>
            )}

            {isRecurringEdit && (
              <SeriesExtendField
                rule={seriesRule}
                count={seriesDates.length}
                last={seriesLast}
                register={register("extendUntil")}
                adding={addDatesOf(watch()).length}
                minDate={eventDate}
                removing={removeDatesOf(watch()).length}
                weekdays={
                  seriesRule === "weekly" ? (
                    <Controller
                      control={control}
                      name="seriesWeekdays"
                      render={({ field }) => (
                        <WeekdayChips
                          value={field.value}
                          // 至少留一天
                          onChange={(next) => next.length && field.onChange(next)}
                        />
                      )}
                    />
                  ) : null
                }
              />
            )}
            {!isRecurringEdit && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>重複</Label>
                  <Controller
                    control={control}
                    name="recurrence"
                    render={({ field }) => (
                      <Select value={field.value} onValueChange={field.onChange}>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {RECURRENCE_OPTIONS.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </div>
                {recurrence === "dates" && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label>日期（同一時間，可加多個）</Label>
                    <Controller
                      control={control}
                      name="recurrenceDates"
                      render={({ field }) => (
                        <RecurrenceDatesField
                          startDate={startWall.slice(0, 10)}
                          value={field.value}
                          onChange={field.onChange}
                        />
                      )}
                    />
                  </div>
                )}
                {recurrence !== "none" && recurrence !== "dates" && (
                  <div className="space-y-2">
                    <Label htmlFor="ev-until">結束</Label>
                    <Controller
                      control={control}
                      name="recurrenceUntil"
                      render={({ field }) => (
                        <RecurrenceUntilField
                          startDate={startWall.slice(0, 10)}
                          value={field.value}
                          onChange={field.onChange}
                        />
                      )}
                    />
                  </div>
                )}
                {recurrence === "weekly" && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label>重複的星期（可多選，如每週二、四）</Label>
                    <Controller
                      control={control}
                      name="recurrenceWeekdays"
                      render={({ field }) => (
                        <WeekdayChips value={field.value} onChange={field.onChange} />
                      )}
                    />
                    <p className="text-xs text-muted-foreground">
                      未選任何星期時，預設每週的同一天重複。
                    </p>
                  </div>
                )}
                {mode === "edit" && recurrence !== "none" && (
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    存檔後這筆會變成重複行程，另外新增 {addDatesOf(watch()).length} 筆（內容、時間照這筆）。
                  </p>
                )}
              </div>
            )}

            {/* 司機接送：勾選後會出現在「司機行程」時間表 */}
            <div className="rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="ev-driver" className="font-medium">
                  需要司機接送
                </Label>
                <Controller
                  control={control}
                  name="driverEnabled"
                  render={({ field }) => (
                    <Switch
                      id="ev-driver"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  )}
                />
              </div>
              {watch("driverEnabled") && (
                <div className="mt-3 space-y-3">
                  <Controller
                    control={control}
                    name="driverTrip"
                    render={({ field }) => (
                      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="接送方式">
                        {DRIVER_TRIPS.map((t) => (
                          <button
                            key={t.value}
                            type="button"
                            role="radio"
                            aria-checked={field.value === t.value}
                            onClick={() => field.onChange(t.value)}
                            className={cn(
                              "rounded-full border px-3 py-1 text-sm transition touch:py-2",
                              field.value === t.value
                                ? "border-primary bg-primary text-primary-foreground"
                                : "hover:bg-accent",
                            )}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    )}
                  />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {!allDay && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">單程車程（司機提早這麼久來接）</Label>
                        <Controller
                          control={control}
                          name="driverPickupMinutes"
                          render={({ field }) => (
                            <Select
                              value={String(field.value)}
                              onValueChange={(v) => field.onChange(Number(v))}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {[...new Set([...DRIVER_PICKUP_OPTIONS, field.value])]
                                  .sort((a, b) => a - b)
                                  .map((m) => (
                                  <SelectItem key={m} value={String(m)}>
                                    {m === 0 ? "不算車程" : `約 ${m} 分鐘`}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                        {/* 同事不知道車程要查多久（11/18 回饋）：一鍵用地圖估，不知道也有預設可用 */}
                        {(watch("location") ?? "").trim() ? (
                          <p className="text-xs text-muted-foreground">
                            {travel ? `地圖估算約 ${travel.minutes} 分鐘。` : "不知道多久？"}
                            <button
                              type="button"
                              className="ml-1 text-primary underline"
                              onClick={() => setTravelSignal((n) => n + 1)}
                            >
                              {travel ? "重新估算" : "用地圖估算"}
                            </button>
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            填了上面的「地點」就能用地圖自動估算；不確定先留 30 分鐘。
                          </p>
                        )}
                      </div>
                    )}
                    {watch("driverTrip") !== "from" && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">上車地點（空白＝{DEFAULT_PICKUP_PLACE}）</Label>
                        <Input
                          {...register("driverPickupLocation")}
                          placeholder={`例：${DEFAULT_PICKUP_PLACE}、公司`}
                        />
                      </div>
                    )}
                    {watch("driverTrip") !== "to" && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">回程送到（空白＝{DEFAULT_PICKUP_PLACE}）</Label>
                        <Input
                          {...register("driverDropoffLocation")}
                          placeholder={`例：${DEFAULT_PICKUP_PLACE}、公司`}
                        />
                      </div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">給司機的備註</Label>
                    <Input {...register("driverNote")} placeholder="例：在 B1 停車場等、要帶輪椅" />
                  </div>
                  <DriverPreview
                    trip={watch("driverTrip")}
                    allDay={allDay}
                    startWall={startWall}
                    endWall={endWall}
                    pickupMinutes={watch("driverPickupMinutes")}
                    pickupLocation={watch("driverPickupLocation")}
                    dropoffLocation={watch("driverDropoffLocation")}
                    location={watch("location") ?? ""}
                    note={watch("driverNote") ?? ""}
                    title={watch("title") ?? ""}
                    passengers={watch("subjectIds")
                      .map((id) => allContacts.find((c) => c.id === id)?.name)
                      .filter((n): n is string => !!n)}
                    passenger={event?.driver?.passenger ?? null}
                    travelMinutes={travel?.minutes ?? null}
                    onAddBuffer={(m) =>
                      setValue("driverPickupMinutes", getValues("driverPickupMinutes") + m)
                    }
                  />
                </div>
              )}
            </div>

            {/* 財務區塊：僅 owner/editor 可見 */}
            {canFinance && (
              <div className="rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <Label htmlFor="ev-fin" className="font-medium">
                    財務（收支）
                  </Label>
                  <Controller
                    control={control}
                    name="financeEnabled"
                    render={({ field }) => (
                      <Switch
                        id="ev-fin"
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    )}
                  />
                </div>
                {!financeOn && feeSkipNote && (
                  <p className="mt-2 text-xs text-muted-foreground">{feeSkipNote}</p>
                )}
                {watch("financeEnabled") && (
                  <div className="mt-3 space-y-3">
                    {separateQuote && (
                      <p className="rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
                        上課形式：<b>{separateQuote.label}</b>（每人 {Math.round(durationMin / subjectIds.length)} 分鐘，各用自己的方案；加收只算一次）
                      </p>
                    )}
                    {billingContact && plans.length > 0 && !separateQuote && (
                      <LessonPlanPicker
                        contactName={billingContact.name}
                        plans={plans}
                        selectedId={financePlanId}
                        subjectCount={subjectIds.length}
                        maxHeadcount={maxHeadcount}
                        onSelect={(id) => {
                          planManualRef.current = true;
                          // 主動換方案＝要用新方案的價錢
                          amountTouchedRef.current = false;
                          setValue("financePlanId", id);
                        }}
                      />
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs">收／支</Label>
                        <Controller
                          control={control}
                          name="financeDirection"
                          render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                              <SelectTrigger className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {FINANCE_DIRECTIONS.map((d) => (
                                  <SelectItem key={d.value} value={d.value}>
                                    {d.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">金額（TWD）</Label>
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          {...register("financeAmount", {
                            onChange: () => {
                              amountTouchedRef.current = true;
                            },
                          })}
                          placeholder="0"
                        />
                      </div>
                    </div>
                    {selectedPlan && isMonthlyPlan(selectedPlan) && (
                      <p className="text-xs text-muted-foreground">
                        {planSummary(selectedPlan)}：
                        {selectedPlan.extra_fee
                          ? `這堂只付${extraLabel(selectedPlan)} ${twd(selectedPlan.extra_fee)}；`
                          : "這堂不另計費（記為 NT$0、已結清，報表照樣計堂數）；"}
                        月底到「報表 → 月薪結算」記錄當月月薪。
                      </p>
                    )}
                    {selectedPlan && !isMonthlyPlan(selectedPlan) && suggestedAmount != null && (
                      <PlanAmountHint
                        summary={planSummary(selectedPlan)}
                        hourly={selectedPlan.billing_mode === "hourly"}
                        minutes={durationMin}
                        suggested={suggestedAmount}
                        extra={
                          selectedPlan.extra_fee
                            ? { label: extraLabel(selectedPlan), fee: selectedPlan.extra_fee }
                            : null
                        }
                        current={Math.round(Number(watch("financeAmount")) || 0)}
                        alert={priceInputsChanged}
                        subjectCount={subjectIds.length}
                        onApply={() => {
                          amountTouchedRef.current = false;
                          setValue("financeAmount", String(suggestedAmount));
                        }}
                      />
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label className="text-xs">費用類別</Label>
                        <Controller
                          control={control}
                          name="financeCategoryId"
                          render={({ field }) => (
                            <CategorySelect
                              value={field.value}
                              label={watch("financeCategory")}
                              onChange={(id, name) => {
                                field.onChange(id);
                                setValue("financeCategory", name ?? "");
                              }}
                            />
                          )}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">付款方式</Label>
                        <Controller
                          control={control}
                          name="financePaymentMethod"
                          render={({ field }) => (
                            <Select
                              value={field.value || undefined}
                              onValueChange={(v) => {
                                field.onChange(v);
                                const meta = PAYMENT_METHODS.find(
                                  (p) => p.value === v,
                                );
                                if (meta)
                                  setValue("financeSettled", meta.defaultSettled);
                              }}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue placeholder="選擇（選填）" />
                              </SelectTrigger>
                              <SelectContent>
                                {PAYMENT_METHODS.map((p) => (
                                  <SelectItem key={p.value} value={p.value}>
                                    {p.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                      </div>
                    </div>

                    {/* 預繳/預付：選擇要扣抵的帳戶 */}
                    {usesPrepaid && (
                      <div className="space-y-1.5 rounded-lg border bg-muted/30 p-2.5">
                        <Label className="text-xs">從預繳帳戶扣抵</Label>
                        <Controller
                          control={control}
                          name="financePrepaidAccountId"
                          render={({ field }) => (
                            <Select
                              value={field.value || undefined}
                              onValueChange={field.onChange}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue placeholder="選擇帳戶" />
                              </SelectTrigger>
                              <SelectContent>
                                {prepaidChoices.length === 0 ? (
                                  <div className="px-2 py-1.5 text-xs text-muted-foreground">
                                    尚無帳戶，請至「設定 → 預繳帳戶」建立
                                  </div>
                                ) : (
                                  prepaidChoices.map((a) => (
                                    <SelectItem key={a.id} value={a.id}>
                                      {a.label}（餘 {twd(a.balance)}
                                      {a.remainingSessions != null
                                        ? ` · 剩 ${a.remainingSessions} 堂`
                                        : ""}
                                      ）
                                    </SelectItem>
                                  ))
                                )}
                              </SelectContent>
                            </Select>
                          )}
                        />
                        {watch("financePrepaidAccountId") ? (
                          <p className="text-xs text-muted-foreground">
                            此堂金額會從帳戶餘額扣抵，不重複計入支出。
                          </p>
                        ) : (
                          <p className="text-xs text-amber-600">
                            未選帳戶時，此堂會當成一般支出計入。
                          </p>
                        )}
                      </div>
                    )}

                    <Controller
                      control={control}
                      name="financeSettled"
                      render={({ field }) => (
                        <label className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={field.value}
                            onCheckedChange={(c) => field.onChange(!!c)}
                          />
                          已結清（款項已收／付）
                        </label>
                      )}
                    />
                    {recurrence !== "none" && mode === "create" && (
                      <p className="text-xs text-muted-foreground">
                        重複／多個日期：每一堂都會各自產生一筆此金額的財務紀錄。
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" disabled={pending || checking}>
                {pending
                  ? "儲存中…"
                  : checking
                    ? "檢查時段…"
                    : isVoiceDraft && !detailsOpen
                      ? "沒問題，新增"
                      : "儲存"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function nowWall(): string {
  return utcToTaipeiWall(new Date().toISOString()).slice(0, 11) + "09:00";
}

/** 家庭老師看到的上課形式（不含金額）；沒選老師時提醒要選，Peggy 的費用統計才算得到 */
function SchedulerLessonNote({
  preview,
  hasParticipants,
}: {
  preview: { teacher: string; label: string } | null | "loading";
  hasParticipants: boolean;
}) {
  if (!hasParticipants) {
    return (
      <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        家教課請在這裡選上課的老師，家長那邊才會記到這堂課的費用。
      </p>
    );
  }
  if (preview === "loading") {
    return <p className="text-xs text-muted-foreground">確認上課形式中…</p>;
  }
  if (!preview) {
    return (
      <p className="text-xs text-muted-foreground">
        這筆不會記上課費（選的人沒有設定收費，或看起來不是上課，例如整天、談話、開會）。
      </p>
    );
  }
  return (
    <p className="rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
      會記成 <b>{preview.teacher}</b> 的 <b>{preview.label}</b> 課（依「誰的行程」選了幾個小孩與「上課方式」判斷；
      只有一個小孩上就把另一個拿掉）。費用會自動記到家長那邊，你看不到金額。
    </p>
  );
}

/** 上課方式：一起上（1對N）或各別上（各 1對1，時間平分） */
function LessonModePicker({
  value,
  count,
  minutes,
  onChange,
}: {
  value: LessonMode;
  count: number;
  minutes: number;
  onChange: (m: LessonMode) => void;
}) {
  const each = minutes > 0 ? Math.round(minutes / count) : null;
  const opts: { v: LessonMode; title: string; sub: string }[] = [
    { v: "together", title: `一起上（1對${count}）`, sub: `${count} 個小孩同一堂` },
    { v: "separate", title: "各別上（各 1對1）", sub: each ? `時間平分，每人 ${each} 分鐘` : "時間平分" },
  ];
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">上課方式</Label>
      <div role="radiogroup" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {opts.map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={value === o.v}
            onClick={() => onChange(o.v)}
            className={cn(
              "min-h-11 rounded-md border px-3 py-2 text-left text-sm",
              value === o.v ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted",
            )}
          >
            {o.title}
            <span className="block text-xs font-normal text-muted-foreground">{o.sub}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** 上課形式：老師的收費方案（1對1／1對2…）切換鈕，附人數不符提示 */
function LessonPlanPicker({
  contactName,
  plans,
  selectedId,
  subjectCount,
  maxHeadcount,
  onSelect,
}: {
  contactName: string;
  plans: RatePlan[];
  selectedId: string | null;
  subjectCount: number;
  maxHeadcount: number;
  onSelect: (id: string) => void;
}) {
  const selected = plans.find((p) => p.id === selectedId) ?? null;
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">上課形式（{contactName}）</Label>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="上課形式">
        {plans.map((p) => {
          const active = p.id === selectedId;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onSelect(p.id)}
              className={cn(
                "rounded-full border px-3 py-1 text-sm transition touch:py-2",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "hover:bg-accent",
              )}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      {selected && selected.headcount > Math.max(subjectCount, 1) && (
        <p className="text-xs text-amber-600">
          {selected.label} 但主角只選了 {subjectCount} 位小孩，要不要補上另一位？
        </p>
      )}
      {subjectCount > maxHeadcount && (
        <p className="text-xs text-amber-600">
          {contactName} 沒有 1對{subjectCount} 的方案，金額先用 {selected?.label ?? "現有方案"} 計算；
          可到「設定 → 人物」新增。
        </p>
      )}
    </div>
  );
}

/** 依方案算出的建議金額；與目前金額不同時提供［套用］ */
function PlanAmountHint({
  summary,
  hourly,
  minutes,
  suggested,
  extra,
  current,
  alert,
  subjectCount,
  onApply,
}: {
  summary: string;
  hourly: boolean;
  minutes: number;
  suggested: number;
  /** 每次加收（如交通費 100） */
  extra: { label: string; fee: number } | null;
  current: number;
  /** 這次改了時間／上課形式：金額不符時用紅字提醒，不然很容易沒看到 */
  alert: boolean;
  subjectCount: number;
  onApply: () => void;
}) {
  const hours = Math.round((minutes / 60) * 100) / 100;
  const each = subjectCount >= 2 ? splitAmount(current || suggested, subjectCount) : null;
  if (alert && current !== suggested) {
    return (
      <div
        role="alert"
        className="space-y-1.5 rounded-md border border-red-300 bg-red-50 p-2.5 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
      >
        <div className="flex items-start gap-1.5 font-semibold">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>
            金額要重算：依方案應為 {twd(suggested)}，目前填 {twd(current)}
          </span>
        </div>
        <div className="text-xs">
          {summary}
          {hourly ? ` × ${hours} 小時` : ""}
          {extra ? ` ＋ ${extra.label} ${twd(extra.fee)}` : ""} = {twd(suggested)}
        </div>
        <Button type="button" size="sm" className="h-7" onClick={onApply}>
          改成 {twd(suggested)}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2">
        <span>
          依方案：{summary}
          {hourly ? ` × ${hours} 小時` : ""}
          {extra ? ` ＋ ${extra.label} ${twd(extra.fee)}` : ""} = {twd(suggested)}
        </span>
        {current !== suggested && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={onApply}
          >
            套用 {twd(suggested)}
          </Button>
        )}
      </div>
      {each && (
        <div>
          統計時 {subjectCount} 位小孩各分 {each.map((n) => twd(n)).join("／")}
        </div>
      )}
    </div>
  );
}

/**
 * 司機接送預覽（秘書 12/7：要切到司機行程頁才知道司機看到什麼、預留時間夠不夠）：
 * ① 時間軸：上車 → 預計到 → 開始，算出預留幾分，不夠標紅／黃，一鍵多提早；
 * ② 司機會看到：跟司機行程頁、「分享／複製」那句一模一樣的文字（同一個函式產生）。
 */
function DriverPreview({
  trip,
  allDay,
  startWall,
  endWall,
  pickupMinutes,
  pickupLocation,
  dropoffLocation,
  location,
  note,
  title,
  passengers,
  passenger,
  travelMinutes,
  onAddBuffer,
}: {
  trip: DriverTrip;
  allDay: boolean;
  startWall: string;
  endWall: string;
  pickupMinutes: number;
  pickupLocation: string;
  dropoffLocation: string;
  location: string;
  note: string;
  title: string;
  /** 主角姓名（司機頁的乘客） */
  passengers: string[];
  /** 沒有主角時的乘客（財務預約） */
  passenger: string | null;
  /** 地圖估的單程車程；沒估過＝null */
  travelMinutes: number | null;
  onAddBuffer: (minutes: number) => void;
}) {
  const legs = driverLegs({
    id: "preview",
    title,
    location,
    starts_at: taipeiWallToUtcISO(startWall),
    ends_at: taipeiWallToUtcISO(endWall),
    all_day: allDay,
    subjectNames: passengers,
    driver: {
      trip,
      pickupMinutes,
      pickupLocation: pickupLocation.trim() || null,
      dropoffLocation: dropoffLocation.trim() || null,
      note: note.trim() || null,
      passenger,
    },
  });
  const home = pickupLocation.trim() || DEFAULT_PICKUP_PLACE;
  const backTo = dropoffLocation.trim() || DEFAULT_PICKUP_PLACE;
  const dest = location.trim() || "（地點未填）";
  const hhmm = (w: string) => w.slice(11, 16);
  const leave = addMinutesToWall(startWall, -pickupMinutes);
  // 預留＝提早的時間 − 地圖車程；沒估過車程就不知道，提示去估
  const buffer = travelMinutes == null ? null : pickupMinutes - travelMinutes;
  const ride = travelMinutes ?? pickupMinutes;

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-2.5 text-sm">
      {!allDay && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">時間檢查</p>
          {trip !== "from" && (
            <div>
              <p>
                去程 <b>{hhmm(leave)}</b> {home}上車 → 約 {hhmm(addMinutesToWall(leave, ride))} 到{dest}{" "}
                → <b>{hhmm(startWall)}</b> 開始
              </p>
              {buffer == null ? (
                <p className="text-xs text-muted-foreground">
                  車程還沒用地圖估，抵達時間是照「提早 {pickupMinutes} 分」推的，不確定夠不夠。
                </p>
              ) : (
                <p
                  className={cn(
                    "text-xs",
                    buffer < 0
                      ? "font-medium text-destructive"
                      : buffer < 10
                        ? "font-medium text-amber-600 dark:text-amber-400"
                        : "text-emerald-700 dark:text-emerald-400",
                  )}
                >
                  {buffer < 0
                    ? `地圖車程 ${travelMinutes} 分，只提早 ${pickupMinutes} 分：會遲到約 ${-buffer} 分`
                    : buffer < 10
                      ? `只預留 ${buffer} 分（塞車、停車就不夠）`
                      : `預留 ${buffer} 分`}
                  {buffer < 10 && (
                    <button
                      type="button"
                      className="ml-2 rounded border border-current px-1.5 py-0.5"
                      onClick={() => onAddBuffer(10 - buffer)}
                    >
                      改成預留 10 分
                    </button>
                  )}
                </p>
              )}
            </div>
          )}
          {trip !== "to" && (
            <p>
              回程 <b>{hhmm(endWall)}</b> 結束在{dest}上車 → 約 {hhmm(addMinutesToWall(endWall, ride))} 到
              {backTo}
            </p>
          )}
          {pickupMinutes > 0 && (
            <p className="text-xs text-muted-foreground">
              {trip === "from" ? hhmm(startWall) : hhmm(leave)}–
              {trip === "to" ? hhmm(endWall) : hhmm(addMinutesToWall(endWall, ride))}{" "}
              含車程都不算空檔
            </p>
          )}
        </div>
      )}
      <div className="space-y-1 border-t pt-2">
        <p className="text-xs font-medium text-muted-foreground">
          司機會收到（不含行程名稱；去程目的地上車再講）
        </p>
        {legs.map((l) => (
          <p key={l.kind} className="rounded bg-background px-2 py-1">
            {legLine(l, false, true)}
          </p>
        ))}
        <p className="text-xs text-muted-foreground">
          司機行程頁「分享／複製」給司機的一句話：{legs.map((l) => legForwardText(l)).join("／")}
        </p>
      </div>
    </div>
  );
}

const HABIT_FIELD_LABEL: Record<string, string> = {
  time: "時間",
  calendar: "分類",
  subjects: "主角",
  participants: "相關人物",
  tags: "標籤",
  location: "地點",
  driver: "司機接送",
};

/** 語音解析面板：原句＋待確認／依過去紀錄帶入／假設，讓使用者一眼知道要補什麼 */
function VoicePanel({
  hints,
  summary,
  facts,
  detailsOpen,
  onToggleDetails,
  getCurrent,
}: {
  hints: VoiceHints;
  /** 目前表單的一句話摘要（時　人　事（地）），隨修改即時更新 */
  summary: string;
  /** 摘要外值得一眼看到的設定：要司機、費用、重點 */
  facts: string[];
  detailsOpen: boolean;
  onToggleDetails: () => void;
  getCurrent: () => Record<string, unknown>;
}) {
  const habit = hints.fromHabit.map((f) => HABIT_FIELD_LABEL[f] ?? f);
  const [answering, setAnswering] = useState(false);
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  /** 自己按停止（要改字）→ 不自動送出 */
  const manualStopRef = useRef(false);
  // 按「用語音回答」就直接開始聽，停頓 2.5 秒自動送出（影片回饋：原本會跳鍵盤、要再按麥克風）
  const speech = useSpeech({
    silenceMs: 2500,
    onInterim: (t) => setAnswer(t),
    onFinal: (t) => {
      setAnswer(t);
      if (!manualStopRef.current) void send(t);
    },
    onError: (code) => {
      if (code === "not-allowed" || code === "service-not-allowed") {
        toast.error("麥克風被拒絕，請在瀏覽器允許麥克風權限");
      }
    },
  });
  const startAnswer = () => {
    setAnswering(true);
    if (speech.supported) {
      manualStopRef.current = false;
      speech.start(answer);
    }
  };
  const stopListening = () => {
    manualStopRef.current = true;
    speech.stop();
  };

  const send = async (spoken?: string) => {
    const text = (spoken ?? answer).trim();
    if (!text || !hints.onAnswer || sending) return;
    setSending(true);
    const err = await hints.onAnswer(text, getCurrent());
    setSending(false);
    if (err) {
      toast.error(err);
      return;
    }
    setAnswer("");
    setAnswering(false);
    toast.success("已依你的回答更新，請再確認一次");
  };

  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
      {hints.position && hints.position.total > 1 && (
        <div className="text-xs font-semibold text-primary">
          第 {hints.position.index} / {hints.position.total} 筆（存好後自動帶下一筆）
        </div>
      )}
      {/* 一眼確認：一句話把時間、誰、做什麼、在哪念出來 */}
      <div className="rounded-md bg-background p-2.5">
        <div className="text-base font-semibold leading-relaxed">{summary}</div>
        {facts.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {facts.map((f) => (
              <span key={f} className="rounded-full bg-muted px-2 py-0.5 text-xs">
                {f}
              </span>
            ))}
          </div>
        )}
      </div>
      {hints.warnings.length > 0 ? (
        <ul className="space-y-1">
          {hints.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-xs text-muted-foreground">看起來沒問題，確認上面這句話對就按「沒問題，新增」。</div>
      )}
      {detailsOpen && (
        <>
          <div className="flex items-start gap-2 text-xs">
            <Mic className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <span className="text-muted-foreground">你說：「{hints.transcript}」</span>
          </div>
          {habit.length > 0 && (
            <div className="flex items-start gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
              <History className="mt-0.5 size-3.5 shrink-0" />
              依過去紀錄帶入：{habit.join("、")}（請確認是否相同）
            </div>
          )}
          {hints.assumptions.map((a) => (
            <div key={a} className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              {a}
            </div>
          ))}
        </>
      )}

      {/* 用語音回答／補充：不必手動改選單 */}
      {hints.onAnswer &&
        (answering ? (
          <div className="space-y-2 border-t border-primary/20 pt-2">
            <div className="relative">
              <Textarea
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                rows={2}
                // 支援語音時不自動聚焦：鍵盤彈出會蓋住畫面
                autoFocus={!speech.supported}
                placeholder={speech.listening ? "正在聽…講完停一下就會送出" : "例：是豪哥的，大概一個半小時，地點在信義區"}
                className="bg-background pr-11"
              />
              {speech.supported && (
                <button
                  type="button"
                  onClick={() => (speech.listening ? stopListening() : startAnswer())}
                  disabled={sending}
                  aria-label={speech.listening ? "停止收音" : "用語音回答"}
                  className={cn(
                    "absolute right-2 top-2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition hover:bg-accent disabled:opacity-40",
                    speech.listening && "animate-pulse bg-red-500 text-white hover:bg-red-600",
                  )}
                >
                  {speech.listening ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  stopListening();
                  void send();
                }}
                disabled={sending || !answer.trim()}
              >
                {sending ? <Loader2 className="size-4 animate-spin" /> : <Mic className="size-4" />}
                {sending ? "更新中…" : "送出回答"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  stopListening();
                  setAnswering(false);
                }}
                disabled={sending}
              >
                取消
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            variant={hints.warnings.length ? "default" : "outline"}
            className="w-full"
            onClick={startAnswer}
          >
            <Mic className="size-4" />
            {hints.warnings.length ? "用語音回答上面的問題" : "用語音補充或修改"}
          </Button>
        ))}
      <Button type="button" size="sm" variant="ghost" className="w-full" onClick={onToggleDetails}>
        {detailsOpen ? "收起欄位" : "要改細節？展開全部欄位"}
      </Button>
    </div>
  );
}

const WEEKDAY_ZH = ["日", "一", "二", "三", "四", "五", "六"];

/** yyyy-MM-dd → 10/13（二） */
function shortDateLabel(ds: string): string {
  const [, m, d] = ds.split("-").map(Number);
  return `${m}/${d}（${WEEKDAY_ZH[wallWeekday(`${ds}T12:00`)]}）`;
}

/** yyyy-MM-dd ↔ 本地 Date（月曆元件用；只取年月日，不涉時區換算） */
function dsToDate(ds: string): Date {
  const [y, m, d] = ds.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function dateToDs(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 指定日期（多選）：日期不規則的同一件事（如 10/13、10/16、10/20 都 14:00）。
 * 開始日永遠是第一個（改上面的開始日期即可換），其他日期點「＋ 加日期」展開月曆連續點選，可個別移除。
 * 不用原生 <input type="date">：電腦版 Chrome／Edge 只有點右側小日曆圖示才會開，
 * 透明蓋在按鈕上時點了完全沒反應（2026-10-12 Peggy 回報）。
 */
function RecurrenceDatesField({
  startDate,
  value,
  onChange,
}: {
  startDate: string;
  value: string[];
  onChange: (dates: string[]) => void;
}) {
  const extra = [...new Set(value)].filter((d) => d !== startDate).sort();
  const [picking, setPicking] = useState(false);
  const validStart = /^\d{4}-\d{2}-\d{2}$/.test(startDate);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        <span className="inline-flex items-center rounded-full border border-primary bg-primary px-2.5 py-1 text-sm text-primary-foreground tabular-nums">
          {shortDateLabel(startDate)}
          <span className="ml-1 text-xs opacity-80">開始日</span>
        </span>
        {extra.map((ds) => (
          <span
            key={ds}
            className="inline-flex items-center gap-1 rounded-full border bg-card px-2.5 py-1 text-sm tabular-nums"
          >
            {shortDateLabel(ds)}
            <button
              type="button"
              onClick={() => onChange(extra.filter((d) => d !== ds))}
              aria-label={`移除 ${ds}`}
              className="-mr-1 p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        <button
          type="button"
          onClick={() => setPicking((v) => !v)}
          aria-expanded={picking}
          disabled={!validStart}
          className="inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-1 text-sm text-primary hover:bg-accent disabled:opacity-50"
        >
          {picking ? <ChevronUp className="size-3.5" /> : <Plus className="size-3.5" />}
          {picking ? "收起月曆" : "加日期"}
        </button>
      </div>
      {/* 月曆直接展開在表單裡（不用浮動視窗，手機上不會蓋住或跳出表單）；可連續點多天，再點一次取消 */}
      {picking && validStart && (
        <div className="w-fit rounded-lg border">
          <Calendar
            mode="multiple"
            locale={zhTW}
            defaultMonth={dsToDate(startDate)}
            selected={[startDate, ...extra].map(dsToDate)}
            disabled={{ before: dsToDate(startDate) }}
            onSelect={(dates) =>
              onChange(
                (dates ?? [])
                  .map(dateToDs)
                  .filter((d) => d !== startDate)
                  .sort(),
              )
            }
          />
          <div className="flex justify-end border-t px-2 py-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(false)}>
              完成
            </Button>
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        共 {extra.length + 1} 天、每天同一時間；之後可在任一筆選「此筆與之後全部」一起改或刪。
      </p>
    </div>
  );
}

/**
 * 重複的結束：預設「不結束」（像 Google 日曆，不必選日期），要指定才選「結束於」再挑日期。
 * 行程是一筆一筆實際建好的，不結束＝先排 RECURRENCE_MAX_MONTHS 個月（Elsa 12/1）。
 */
function RecurrenceUntilField({
  startDate,
  value,
  onChange,
}: {
  startDate: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [picked, setMode] = useState<"never" | "date">(value ? "date" : "never");
  // 表單重新帶入（語音草稿等）有日期時，一律顯示日期
  const mode = value ? "date" : picked;
  const lastDate = plusMonths(startDate, RECURRENCE_MAX_MONTHS);
  return (
    <div className="space-y-2">
      <Select
        value={mode}
        onValueChange={(m) => {
          const next = m as "never" | "date";
          setMode(next);
          onChange(next === "never" ? "" : value || plusMonths(startDate, 3));
        }}
      >
        <SelectTrigger id="ev-until" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="never">不結束</SelectItem>
          <SelectItem value="date">結束於…（自訂日期）</SelectItem>
        </SelectContent>
      </Select>
      {mode === "date" ? (
        <Input
          type="date"
          aria-label="重複到哪天"
          min={startDate}
          max={lastDate}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          先排到 {lastDate.replaceAll("-", "/")}，之後可在任一筆用「延長重複」再加。
        </p>
      )}
    </div>
  );
}

/**
 * 「標題後面加主角名」開關：只在有非本人的主角時出現。
 * Peggy 回饋：本人和豪哥一起上的課，標題只要「0730小游」，不要「-豪哥」。
 */
function SubjectSuffixToggle({
  control,
  title,
  subjectNames,
  familyNames,
}: {
  control: import("react-hook-form").Control<FormValues>;
  title: string;
  subjectNames: string[];
  familyNames: string[];
}) {
  if (subjectNames.length === 0) return null;
  return (
    <Controller
      control={control}
      name="suffixSubjects"
      render={({ field }) => {
        const preview = applySubjectTitle(title, field.value ? subjectNames : [], familyNames);
        return (
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <Checkbox
              className="mt-0.5"
              checked={field.value}
              onCheckedChange={(c) => field.onChange(!!c)}
            />
            <span>
              標題後面加上主角名（-{subjectNames.join("、")}）
              {title.trim() && (
                <span className="block text-foreground">存檔後標題：{preview}</span>
              )}
            </span>
          </label>
        );
      }}
    />
  );
}

const RULE_LABEL: Record<string, string> = {
  daily: "每天",
  weekly: "每週",
  biweekly: "每兩週",
  monthly: "每月",
};

/** 星期多選籤（每週二、四） */
function WeekdayChips({
  value,
  onChange,
}: {
  value: number[];
  onChange: (next: number[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {WEEKDAY_CHIPS.map((w) => {
        const on = value.includes(w.value);
        return (
          <button
            key={w.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((d) => d !== w.value) : [...value, w.value])}
            className={
              "flex size-9 items-center justify-center rounded-full border text-sm font-medium transition " +
              (on
                ? "border-primary bg-primary text-primary-foreground"
                : "hover:border-primary hover:bg-accent")
            }
          >
            {w.label}
          </button>
        );
      })}
    </div>
  );
}

/** 編輯重複行程：顯示系列共幾次；星期、「重複到」可直接改（多的新增、少的刪掉之後的筆） */
function SeriesExtendField({
  rule,
  count,
  last,
  register: reg,
  adding,
  removing,
  minDate,
  weekdays,
}: {
  rule: string | null;
  count: number;
  last: string | null;
  register: import("react-hook-form").UseFormRegisterReturn;
  adding: number;
  removing: number;
  minDate: string | null;
  /** 每週系列的星期選擇（其他規則＝null） */
  weekdays: React.ReactNode;
}) {
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label className="font-medium">重複</Label>
      <p className="text-sm">
        {rule ? RULE_LABEL[rule] ?? "重複" : "指定日期"}
        {last ? `，目前到 ${shortDateLabel(last)}，共 ${count} 次` : ""}
      </p>
      {weekdays && (
        <div className="space-y-1.5">
          <Label className="text-xs">
            每週幾（從這一筆{minDate ? ` ${shortDateLabel(minDate)}` : ""} 起套用）
          </Label>
          {weekdays}
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="ev-extend" className="text-xs">
          重複到（改日期即可延長或提早結束）
        </Label>
        <Input id="ev-extend" type="date" min={minDate ?? undefined} {...reg} />
        {adding > 0 && (
          <p className="text-xs text-primary">存檔後會再新增 {adding} 筆（內容、時間照這筆）。</p>
        )}
        {removing > 0 && (
          <p className="text-xs font-medium text-destructive">
            存檔後會刪除之後的 {removing} 筆（連同它們的費用紀錄）。
          </p>
        )}
      </div>
      {!rule && (
        <p className="text-xs text-muted-foreground">
          指定日期的系列只能提早結束；要加日期，請另外新增一筆「指定日期」行程。
        </p>
      )}
    </div>
  );
}

/** 分類選單的一項：色點＋名稱；代登的分類標「代登」 */
function CalendarOption({ c }: { c: AccessibleCalendar }) {
  return (
    <span className="flex items-center gap-2">
      <span className="size-2.5 rounded-full" style={{ backgroundColor: c.color }} />
      {c.name}
      {c.effectiveRole === "keyer" && (
        <span className="rounded bg-violet-100 px-1.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-950 dark:text-violet-200">
          代登{c.ownerName ? `・${c.ownerName}` : ""}
        </span>
      )}
    </span>
  );
}

/** 有代登分類時分組：代登給誰（排前面）→ 其他被分享的 → 我自己的 */
function calendarGroups(cals: AccessibleCalendar[]): { label: string; items: AccessibleCalendar[] }[] {
  const groups = new Map<string, AccessibleCalendar[]>();
  const add = (label: string, c: AccessibleCalendar) => groups.set(label, [...(groups.get(label) ?? []), c]);
  for (const c of cals.filter((x) => x.effectiveRole === "keyer")) add(`幫${c.ownerName ?? "對方"}登（對方看得到）`, c);
  for (const c of cals.filter((x) => !x.isOwned && x.effectiveRole !== "keyer")) add("被分享的分類", c);
  for (const c of cals.filter((x) => x.isOwned)) add("我自己的（只有我看得到）", c);
  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}
