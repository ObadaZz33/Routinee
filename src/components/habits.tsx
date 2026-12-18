"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Archive, Check, Circle, Flame, History, Minus, Pencil, Plus, RefreshCw, RotateCcw, Sprout } from "lucide-react";
import { useLanguage } from "@/components/language";
import { Dialog, Empty, Progress } from "@/components/primitives";
import { ZoneField } from "@/components/editors";
import { formatDate } from "@/lib/model";
import { errorText, rpc, supabase } from "@/lib/supabase";
import type { Habit, HabitDay, HabitInput, HabitsOverview } from "@/lib/habits";
import "./habits.css";

const weekdayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const arabicWeekdays = ["الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد"];
type Mutation = { name: "habit_save" | "habit_log" | "habit_archive"; args: Record<string, unknown> };
type Failure = { kind: "account" | "load" | "action"; message: string };
class AccountChangedError extends Error {}

async function checkAccount(expectedUserId: string) {
  if (!supabase) throw new AccountChangedError();
  const { data, error } = await supabase.auth.getSession();
  if (error || data.session?.user.id !== expectedUserId) throw new AccountChangedError();
}

export function HabitsPage({ userId, zone, resetAction }: { userId: string; zone: string; resetAction?: ReactNode }) {
  const { t, locale, translate } = useLanguage();
  const [saved, setSaved] = useState<{ owner: string; archived: boolean; overview: HabitsOverview } | null>(null);
  const [archived, setArchived] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [editing, setEditing] = useState<{ owner: string; habit?: Habit } | null>(null);
  const [logging, setLogging] = useState<{ owner: string; habit: Habit } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const alive = useRef(false);
  const epoch = useRef(0);
  const lock = useRef(false);
  const viewingArchive = useRef(false);
  const todayHeading = useId();
  const archivedHeading = useId();

  const request = useCallback(async (view: boolean, mutation?: Mutation) => {
    if (!alive.current || lock.current) return false;
    lock.current = true;
    const started = epoch.current;
    const valid = () => alive.current && started === epoch.current;
    setPending(true);
    async function protectedRpc<T>(name: string, args: Record<string, unknown>) {
      await checkAccount(userId);
      if (!valid()) throw new AccountChangedError();
      const result = await rpc<T>(name, args);
      await checkAccount(userId);
      if (!valid()) throw new AccountChangedError();
      return result;
    }
    try {
      if (mutation) await protectedRpc(mutation.name, { ...mutation.args, p_expected_user: userId });
      const overview = await protectedRpc<HabitsOverview>("habits_overview", { p_archived: view });
      if (!valid()) return false;
      setSaved({ owner: userId, archived: view, overview });
      setFailure(null);
      return true;
    } catch (error) {
      if (!valid()) return false;
      if (error instanceof AccountChangedError) {
        setSaved(null); setEditing(null); setLogging(null); setDetailId(null);
        setFailure({ kind: "account", message: "" });
      } else setFailure({ kind: mutation ? "action" : "load", message: errorText(error) });
      return false;
    } finally {
      if (valid()) { lock.current = false; setPending(false); }
    }
  }, [userId]);

  useEffect(() => {
    alive.current = true;
    epoch.current++;
    lock.current = false;
    viewingArchive.current = false;
    setSaved(null); setArchived(false); setPending(false); setFailure(null);
    setEditing(null); setLogging(null); setDetailId(null);
    const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id === userId) return;
      epoch.current++;
      lock.current = false;
      setSaved(null); setEditing(null); setLogging(null); setDetailId(null); setPending(false);
      setFailure({ kind: "account", message: "" });
    }).data.subscription;
    void request(false);
    function refresh() {
      if (document.visibilityState !== "hidden") void request(viewingArchive.current);
    }
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      alive.current = false;
      epoch.current++;
      subscription?.unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [request, userId]);

  const overview = saved?.owner === userId && saved.archived === archived ? saved.overview : null;
  const habits = overview?.habits.filter(habit => habit.archived === archived) ?? [];
  const due = habits.filter(habit => habit.today.scheduled);
  const other = habits.filter(habit => !habit.today.scheduled);
  const complete = due.filter(habit => habit.today.complete).length;
  const detail = detailId ? habits.find(habit => habit.id === detailId) : null;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const accountChanged = failure?.kind === "account";
  const genericFailure = accountChanged
    ? t("Your account changed. Sign in again to open your habits.", "تغيّر حسابك. سجّل الدخول مجددًا لفتح عاداتك.")
    : failure?.kind === "action"
      ? t("Your habit could not be updated. Check your connection and try again.", "تعذّر تحديث العادة. تحقّق من اتصالك وحاول مجددًا.")
      : t("Your habits could not be loaded. Check your connection and try again.", "تعذّر تحميل العادات. تحقّق من اتصالك وحاول مجددًا.");
  const translated = failure?.message ? translate(failure.message) : "";
  const failureMessage = translated && translated !== failure?.message ? translated : genericFailure;

  function switchView(next: boolean) {
    viewingArchive.current = next;
    setArchived(next);
    setDetailId(null);
    void request(next);
  }
  async function saveHabit(id: string, data: HabitInput) {
    const success = await request(archived, { name: "habit_save", args: { p_id: id, p_data: data } });
    if (success) setEditing(null);
    return success;
  }
  async function archiveHabit(habit: Habit, next: boolean) {
    const success = await request(archived, { name: "habit_archive", args: { p_id: habit.id, p_archived: next } });
    if (success) { setEditing(null); setDetailId(null); }
    return success;
  }
  async function logHabit(habit: Habit, value: number) {
    const success = await request(archived, { name: "habit_log", args: { p_id: habit.id, p_day: habit.today.day, p_value: value } });
    if (success) setLogging(null);
    return success;
  }
  function row(habit: Habit) {
    return <HabitRow key={habit.id} habit={habit} busy={pending || accountChanged}
      onToggle={() => void logHabit(habit, habit.today.complete ? 0 : habit.target)}
      onProgress={() => setLogging({ owner: userId, habit })} onDetail={() => setDetailId(habit.id)}
      onEdit={() => setEditing({ owner: userId, habit })} onRestore={() => void archiveHabit(habit, false)} />;
  }

  return <div className="habits-page">
    <section className="page-heading habits-heading">
      <div><h1>{t("Habits", "العادات")}</h1><p>{t("Small steps, repeated your way.", "خطوات صغيرة، تتكرر على طريقتك.")}</p></div>
      <div className="button-group">
        {resetAction}
        <button type="button" className="icon-button" aria-label={t("Refresh habits", "تحديث العادات")} disabled={pending || accountChanged} onClick={() => void request(archived)}><RefreshCw aria-hidden="true" /></button>
        <button type="button" className="button primary" disabled={pending || accountChanged} onClick={() => setEditing({ owner: userId })}><Plus aria-hidden="true" />{t("Add habit", "إضافة عادة")}</button>
      </div>
    </section>

    <div className="habits-view-controls">
      <button type="button" className="button quiet" aria-pressed={archived} disabled={pending || accountChanged} onClick={() => switchView(!archived)}>
        {archived ? <Sprout aria-hidden="true" /> : <Archive aria-hidden="true" />}{archived ? t("Active habits", "العادات النشطة") : t("Archived habits", "العادات المؤرشفة")}
      </button>
      {pending && overview && <span className="habits-saving" role="status">{t("Updating…", "جارٍ التحديث…")}</span>}
    </div>
    {failure && <div className="habits-error" role="alert"><p>{failureMessage}</p>
      {!accountChanged && <button type="button" className="button secondary" disabled={pending} onClick={() => void request(archived)}>{t("Try again", "المحاولة مجددًا")}</button>}
    </div>}

    {!overview ? <section className="panel habits-loading" aria-busy={!failure}><Sprout aria-hidden="true" /><p>{failure ? t("Your habits will appear here when you reconnect.", "ستظهر عاداتك هنا عند استعادة الاتصال.") : t("Opening your habits…", "جارٍ فتح عاداتك…")}</p></section>
      : archived ? <section className="panel" aria-labelledby={archivedHeading}>
        <div className="panel-heading"><h2 id={archivedHeading}><Archive aria-hidden="true" />{t("Archived habits", "العادات المؤرشفة")}</h2><span className="count">{number.format(habits.length)}</span></div>
        {habits.length ? <><p className="habits-panel-note">{t("Your history stays saved. Restore a habit whenever you’re ready.", "يبقى سجلك محفوظًا. استعد أي عادة عندما تكون مستعدًا.")}</p><ul className="habit-list">{habits.map(row)}</ul></>
          : <Empty icon={Archive} title={t("No archived habits", "لا توجد عادات مؤرشفة")} detail={t("Habits you archive will stay here with their history.", "ستبقى العادات التي تؤرشفها هنا مع سجلها.")} />}
      </section> : <>
        <section className="habits-today-progress" aria-label={t("Today’s habit progress", "تقدّم عادات اليوم")}>
          <div><span>{t("Today’s progress", "تقدّم اليوم")}</span><strong>{t(`${number.format(complete)} of ${number.format(due.length)} complete`, `أُنجزت ${number.format(complete)} من ${number.format(due.length)}`)}</strong></div>
          <Progress value={due.length ? complete / due.length * 100 : 0} label={t("Daily habit completion", "نسبة إكمال عادات اليوم")} />
        </section>
        <section className="panel" aria-labelledby={todayHeading}>
          <div className="panel-heading"><h2 id={todayHeading}><Sprout aria-hidden="true" />{t("Today’s habits", "عادات اليوم")}</h2><span className="count">{number.format(due.length)}</span></div>
          {due.length ? <ul className="habit-list">{due.map(row)}</ul>
            : <Empty icon={Sprout} title={habits.length ? t("A quiet day for your habits", "يوم هادئ لعاداتك") : t("Start with one small habit", "ابدأ بعادة صغيرة واحدة")}
              detail={habits.length ? t("None of your habits are scheduled for today.", "لا توجد عادات مجدولة لليوم.") : t("Add a habit to check off, or track pages and minutes.", "أضف عادة لتحديد إنجازها، أو لتتبّع الصفحات والدقائق.")} />}
        </section>
        {other.length > 0 && <details className="panel habits-other"><summary><span>{t("Other habits", "العادات الأخرى")}</span><span className="count">{number.format(other.length)}</span></summary><ul className="habit-list">{other.map(row)}</ul></details>}
      </>}

    {editing?.owner === userId && <HabitEditor habit={editing.habit} zone={zone} busy={pending} saveError={failure?.kind === "action" ? failureMessage : undefined} onClose={() => setEditing(null)} onSave={saveHabit}
      onArchive={editing.habit ? () => archiveHabit(editing.habit!, true) : undefined} />}
    {logging?.owner === userId && <HabitProgress habit={logging.habit} busy={pending} saveError={failure?.kind === "action" ? failureMessage : undefined} onClose={() => setLogging(null)} onSave={value => logHabit(logging.habit, value)} />}
    {detail && <HabitHistory habit={detail} onClose={() => setDetailId(null)} />}
  </div>;
}

function HabitRow({ habit, busy, onToggle, onProgress, onDetail, onEdit, onRestore }: {
  habit: Habit; busy: boolean; onToggle: () => void; onProgress: () => void; onDetail: () => void; onEdit: () => void; onRestore: () => void;
}) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const done = habit.today.complete;
  const value = habit.unit === "checkoff" ? done ? t("Done today", "أُنجزت اليوم") : t("Not done yet", "لم تُنجز بعد")
    : t(`${number.format(habit.today.value)} / ${number.format(habit.target)} ${habit.unit === "pages" ? "pages" : "min"}`,
      `${number.format(habit.today.value)} / ${number.format(habit.target)} ${habit.unit === "pages" ? "صفحة" : "د"}`);
  return <li className={`habit-row${done ? " is-complete" : ""}`} data-habit-row="">
    <div className="habit-row-main">
      {habit.archived ? <span className="habit-archived-icon"><Archive aria-hidden="true" /></span>
        : <button type="button" role="checkbox" aria-checked={done} aria-label={habit.title} className="habit-check" disabled={busy || !habit.today.scheduled} onClick={onToggle}>
          <span>{done && <Check size={17} aria-hidden="true" />}</span>
        </button>}
      <div className="habit-row-copy"><h3>{habit.title}</h3><p>{!habit.today.scheduled && !habit.archived ? t("Not scheduled today", "غير مجدولة لليوم") : value}</p>
        {habit.streak > 0 && <span className="habit-streak"><Flame size={14} aria-hidden="true" />{t(`${number.format(habit.streak)} ${habit.streak === 1 ? "day" : "days"} streak`, `سلسلة من ${number.format(habit.streak)} يوم`)}</span>}
      </div>
      <div className="habit-row-actions">
        <button type="button" className="icon-button" aria-label={t(`View progress for ${habit.title}`, `عرض تقدّم ${habit.title}`)} onClick={onDetail}><History size={18} aria-hidden="true" /></button>
        {!habit.archived && <button type="button" className="icon-button" aria-label={t(`Edit ${habit.title}`, `تعديل ${habit.title}`)} disabled={busy} onClick={onEdit}><Pencil size={17} aria-hidden="true" /></button>}
      </div>
    </div>
    {habit.archived ? <div className="habit-row-footer"><button type="button" className="button secondary" disabled={busy} aria-label={t(`Restore ${habit.title}`, `استعادة ${habit.title}`)} onClick={onRestore}><RotateCcw aria-hidden="true" />{t("Restore", "استعادة")}</button></div>
      : habit.unit !== "checkoff" && habit.today.scheduled && <div className="habit-row-footer habit-numeric-progress"><Progress value={habit.today.value / habit.target * 100} label={t(`Progress for ${habit.title}`, `تقدّم ${habit.title}`)} />
        <button type="button" className="button quiet" disabled={busy} aria-label={t(`Set progress for ${habit.title}`, `تسجيل تقدّم ${habit.title}`)} onClick={onProgress}>{t("Set progress", "تسجيل التقدّم")}</button>
      </div>}
  </li>;
}

function HabitEditor({ habit, zone, busy, saveError, onClose, onSave, onArchive }: {
  habit?: Habit; zone: string; busy: boolean; saveError?: string; onClose: () => void; onSave: (id: string, data: HabitInput) => Promise<boolean>; onArchive?: () => Promise<boolean>;
}) {
  const { t, translate } = useLanguage();
  const [id] = useState(() => habit?.id ?? crypto.randomUUID());
  const [unit, setUnit] = useState<HabitInput["unit"]>(habit?.unit ?? "checkoff");
  const [repeat, setRepeat] = useState(habit?.weekdays.length ? "selected" : "daily");
  const [error, setError] = useState("");
  const [failedSave, setFailedSave] = useState(false);
  const errorId = useId();
  const scheduleHint = useId();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFailedSave(false);
    const form = new FormData(event.currentTarget);
    const weekdays = repeat === "daily" ? [] : form.getAll("weekdays").map(Number);
    if (repeat === "selected" && !weekdays.length) { setError(t("Choose at least one weekday.", "اختر يومًا واحدًا على الأقل من أيام الأسبوع.")); return; }
    const title = String(form.get("title") ?? "").trim();
    if (!title) { setError(t("Enter a habit name.", "أدخل اسم العادة.")); return; }
    setError("");
    const savedUnit = habit?.unit ?? unit;
    const success = await onSave(id, { title, unit: savedUnit, target: savedUnit === "checkoff" ? 1 : Number(form.get("target")), weekdays, timezone: habit?.timezone ?? String(form.get("timezone")) });
    if (!success) { setFailedSave(true); setError(t("Your habit could not be saved. Check your connection and try again.", "تعذّر حفظ العادة. تحقّق من اتصالك وحاول مجددًا.")); }
  }
  async function archive() {
    if (busy || !onArchive) return;
    setError("");
    if (!await onArchive()) { setFailedSave(true); setError(t("Your habit could not be archived. Try again.", "تعذّرت أرشفة العادة. حاول مجددًا.")); }
  }
  return <Dialog title={habit ? t("Edit habit", "تعديل عادة") : t("Add habit", "إضافة عادة")} onClose={onClose} dismissible={!busy}>
    <form className="form habit-form" onSubmit={submit} aria-describedby={error ? errorId : undefined}>
      <label>{t("Habit name", "اسم العادة")}<input name="title" defaultValue={habit?.title ?? ""} maxLength={160} required autoFocus disabled={busy} /></label>
      <div className="form-grid">
        <label>{t("Track by", "طريقة التتبّع")}<select name="unit" aria-label={t("Track by", "طريقة التتبّع")} value={unit} onChange={event => setUnit(event.target.value as HabitInput["unit"])} disabled={busy || !!habit}>
          <option value="checkoff">{t("Check off", "تحديد الإنجاز")}</option><option value="pages">{t("Pages", "الصفحات")}</option><option value="min">{t("Minutes", "الدقائق")}</option>
        </select></label>
        {unit !== "checkoff" && <label>{t("Daily target", "الهدف اليومي")}<input name="target" type="number" min="1" max="1000000000" step="1" defaultValue={habit?.unit === unit ? habit.target : unit === "pages" ? 10 : 20} required disabled={busy} /></label>}
      </div>
      {habit && <p className="field-hint">{t("To track a different unit, create a new habit.", "لتتبّع وحدة مختلفة، أنشئ عادة جديدة.")}</p>}
      <label>{t("Repeat", "التكرار")}<select aria-label={t("Repeat", "التكرار")} value={repeat} onChange={event => { setRepeat(event.target.value); setError(""); }} disabled={busy}>
        <option value="daily">{t("Every day", "كل يوم")}</option><option value="selected">{t("Selected days", "أيام محددة")}</option>
      </select></label>
      {repeat === "selected" && <fieldset className="weekday-fields habit-weekdays" aria-describedby={error ? errorId : undefined} disabled={busy}><legend>{t("Days of the week", "أيام الأسبوع")}</legend>
        {weekdayNames.map((name, index) => <label key={name}><input type="checkbox" name="weekdays" value={index + 1} defaultChecked={habit?.weekdays.includes(index + 1)} />{t(name, arabicWeekdays[index])}</label>)}
      </fieldset>}
      {habit ? <div className="habit-zone"><strong>{t("Time zone", "المنطقة الزمنية")}</strong><span dir="ltr">{habit.timezone.replaceAll("_", " ")}</span><p className="field-hint">{t("This habit keeps its original time zone so past days stay consistent.", "تحتفظ هذه العادة بمنطقتها الزمنية الأصلية ليبقى سجل الأيام السابقة متّسقًا.")}</p></div> : <ZoneField value={zone} />}
      {habit && <p className="field-hint" id={scheduleHint}>{t("Changes apply from today. Earlier history stays saved.", "تسري التغييرات من اليوم، ويبقى السجل السابق محفوظًا.")}</p>}
      {error && <p className="form-error" role="alert" id={errorId}>{failedSave ? saveError ?? translate(error) : translate(error)}</p>}
      <div className="form-actions"><button type="button" className="button quiet" disabled={busy} onClick={onClose}>{t("Cancel", "إلغاء")}</button><button type="submit" className="button primary" disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Save habit", "حفظ العادة")}</button></div>
      {habit && <div className="habit-archive-action"><p>{t("Archive this habit to keep its history and remove it from your daily list.", "أرشف هذه العادة للاحتفاظ بسجلها وإزالتها من قائمتك اليومية.")}</p><button type="button" className="button quiet" disabled={busy} onClick={() => void archive()}><Archive aria-hidden="true" />{t("Archive habit", "أرشفة العادة")}</button></div>}
    </form>
  </Dialog>;
}

function HabitProgress({ habit, busy, saveError, onClose, onSave }: { habit: Habit; busy: boolean; saveError?: string; onClose: () => void; onSave: (value: number) => Promise<boolean> }) {
  const { t, locale } = useLanguage();
  const [error, setError] = useState(false);
  const hintId = useId();
  const errorId = useId();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(false);
    const value = Number(new FormData(event.currentTarget).get("value"));
    if (!await onSave(value)) setError(true);
  }
  return <Dialog title={t("Set progress", "تسجيل التقدّم")} onClose={onClose} dismissible={!busy}>
    <form className="form habit-form" onSubmit={submit}>
      <div className="habit-log-context"><strong>{habit.title}</strong><p>{formatDate(habit.today.day, { weekday: "long", month: "long", day: "numeric" }, locale)}</p><span dir="ltr">{habit.timezone.replaceAll("_", " ")}</span></div>
      <label>{habit.unit === "pages" ? t("Pages completed", "الصفحات المنجزة") : t("Minutes completed", "الدقائق المنجزة")}
        <input name="value" type="number" min="0" max="1000000000" step="1" defaultValue={habit.today.value} required autoFocus disabled={busy} aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`} />
      </label>
      <p className="field-hint" id={hintId}>{t("Enter your total for this day. Save zero to clear your progress.", "أدخل إجمالي ما أنجزته في هذا اليوم. احفظ صفرًا لمسح التقدّم.")}</p>
      {error && <p className="form-error" role="alert" id={errorId}>{saveError ?? t("Your progress could not be saved. Check your connection and try again.", "تعذّر حفظ التقدّم. تحقّق من اتصالك وحاول مجددًا.")}</p>}
      <div className="form-actions"><button type="button" className="button quiet" disabled={busy} onClick={onClose}>{t("Cancel", "إلغاء")}</button><button type="submit" className="button primary" disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Save progress", "حفظ التقدّم")}</button></div>
    </form>
  </Dialog>;
}

function HabitHistory({ habit, onClose }: { habit: Habit; onClose: () => void }) {
  const { t, locale } = useLanguage();
  const [selectedDay, setSelectedDay] = useState(habit.today.day);
  const selected = habit.history.find(day => day.day === selectedDay) ?? habit.today;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  function dayStatus(day: HabitDay) {
    return !day.scheduled ? t("Rest day", "يوم راحة") : day.complete ? t("Done", "مكتمل") : day.value > 0 ? t("Partial", "تقدّم جزئي") : t("Not completed", "غير مكتمل");
  }
  function label(day: HabitDay) {
    const date = formatDate(day.day, { weekday: "long", month: "long", day: "numeric" }, locale);
    const amount = day.unit === "checkoff" ? "" : t(`, ${number.format(day.value)} of ${number.format(day.target)} ${day.unit === "pages" ? "pages" : "min"}`, `، ${number.format(day.value)} من ${number.format(day.target)} ${day.unit === "pages" ? "صفحة" : "د"}`);
    return `${date}: ${dayStatus(day)}${amount}`;
  }
  const completed = habit.history.filter(day => day.scheduled && day.complete).length;
  const scheduled = habit.history.filter(day => day.scheduled).length;
  return <Dialog title={habit.title} onClose={onClose}>
    <div className="habit-history">
      <div className="habit-history-totals"><div><Flame aria-hidden="true" /><strong>{number.format(habit.streak)}</strong><span>{t("day streak", "يوم في السلسلة")}</span></div><div><Check aria-hidden="true" /><strong>{number.format(completed)} / {number.format(scheduled)}</strong><span>{t("scheduled days completed", "يوم مجدول مكتمل")}</span></div></div>
      <div><h3>{t("Last 28 days", "آخر ٢٨ يومًا")}</h3><p className="field-hint">{t("Streaks count scheduled days. You still have today to keep going.", "تُحسب السلسلة من الأيام المجدولة. ما زال بإمكانك الإنجاز اليوم.")}</p></div>
      <ul className="habit-history-grid" aria-label={t("28-day habit history", "سجل العادة خلال ٢٨ يومًا")}>
        {habit.history.map(day => <li key={day.day} data-habit-day={day.day} data-complete={day.complete ? "true" : "false"} className={!day.scheduled ? "is-rest" : day.complete ? "is-done" : day.value > 0 ? "is-partial" : "is-missed"}>
          <button type="button" aria-label={label(day)} aria-pressed={selected.day === day.day} onClick={() => setSelectedDay(day.day)}>
            <span>{number.format(Number(day.day.slice(-2)))}</span>{day.complete ? <Check size={16} aria-hidden="true" /> : day.value > 0 ? <Circle size={13} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
          </button>
        </li>)}
      </ul>
      <div className="habit-selected-day" data-habit-selected-day={selected.day} role="status" aria-live="polite" aria-atomic="true">
        <time dateTime={selected.day}>{formatDate(selected.day, { weekday: "long", month: "short", day: "numeric", year: "numeric" }, locale)}</time>
        <strong>{t(`${number.format(selected.value)} / ${number.format(selected.target)}${selected.unit === "checkoff" ? "" : selected.unit === "pages" ? " pages" : " min"}`,
          `${number.format(selected.value)} / ${number.format(selected.target)}${selected.unit === "checkoff" ? "" : selected.unit === "pages" ? " صفحة" : " د"}`)}</strong>
        <span>{dayStatus(selected)}</span>
      </div>
      <ul className="habit-history-legend"><li><Check aria-hidden="true" />{t("Done", "مكتمل")}</li><li><Circle aria-hidden="true" />{t("Partial", "جزئي")}</li><li><Minus aria-hidden="true" />{t("Not completed", "غير مكتمل")}</li><li className="habit-rest-legend">{t("Rest days are shaded", "أيام الراحة مظلّلة")}</li></ul>
      <p className="habit-history-schedule">{habit.weekdays.length ? habit.weekdays.map(day => t(weekdayNames[day - 1], arabicWeekdays[day - 1])).join(t(", ", "، ")) : t("Every day", "كل يوم")}<span dir="ltr">{habit.timezone.replaceAll("_", " ")}</span></p>
    </div>
  </Dialog>;
}
