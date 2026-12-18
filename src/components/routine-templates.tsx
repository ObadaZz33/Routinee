"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Archive, ChevronDown, ListChecks, Pencil, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import type { RoutineApplyInput, RoutineApplyResult, RoutineDayDraft, RoutineTask, RoutineTaskChoice, RoutineTaskChoices, RoutineTemplate } from "@/lib/routines";
import { formatDate } from "@/lib/model";
import { supabase } from "@/lib/supabase";
import { trackSave } from "@/lib/save-feedback";
import { useLanguage } from "./language";
import { Dialog, Empty } from "./primitives";
import { RoutineTaskPicker } from "./routine-task-picker";
import "./routine-templates.css";

type TaskDraft = { key: string; title: string; end_time: string; notes: string; reminder: string; selected: boolean; expanded: boolean; sourceId?: string };
type Editor = { id: string; name: string; tasks: TaskDraft[]; fresh: boolean; error: string; day?: string };
type Review = { requestId: string; template: RoutineTemplate; day: string; timezone: string; tasks: TaskDraft[]; submitted: RoutineApplyInput | null; state: "editing" | "adding" | "uncertain" | "added"; count: number; error: string };
type Props = { userId: string; zone: string; today: string; onApplied: () => Promise<void>; initialDay?: RoutineDayDraft | null; onDayConsumed?: () => void; resetAction?: ReactNode };
class AccountChangedError extends Error {}
class RpcFailure extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}

function taskFields(task?: RoutineTask) {
  return { title: task?.title ?? "", end_time: task?.end_time.slice(0, 5) ?? "09:00", notes: task?.notes ?? "",
    reminder: task?.reminder == null ? "" : String(task.reminder), expanded: !!task?.notes || task?.reminder != null };
}

function draftTask(task?: RoutineTask): TaskDraft {
  return { key: crypto.randomUUID(), selected: true, ...taskFields(task) };
}

function dayEditor(day: RoutineDayDraft): Editor {
  return { id: crypto.randomUUID(), name: "", tasks: day.tasks.map(draftTask), fresh: true, error: "", day: day.day };
}

function cleanTask(task: TaskDraft): RoutineTask | null {
  const title = task.title.trim(), notes = task.notes.trim();
  const reminder = task.reminder === "" ? null : Number(task.reminder);
  if (!title || title.length > 160 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.end_time) || notes.length > 5000 || reminder !== null && (!Number.isInteger(reminder) || reminder < 0 || reminder > 10080)) return null;
  return { title, end_time: task.end_time, notes: notes || null, reminder };
}

function lastDay(today: string) {
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year + 1, month - 1, Math.min(day, new Date(Date.UTC(year + 1, month, 0)).getUTCDate()))).toISOString().slice(0, 10);
}

function TaskFields({ tasks, locked, preview, onChange, onRemove }: {
  tasks: TaskDraft[]; locked: boolean; preview: boolean; onChange: (key: string, changes: Partial<TaskDraft>) => void;
  onRemove: (key: string) => void;
}) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale);
  return <div className="routine-task-list">{tasks.map((task, index) => {
    const n = number.format(index + 1);
    const disabled = preview && !task.selected;
    return <fieldset className={`routine-task-fields${disabled ? " is-excluded" : ""}`} key={task.key} disabled={locked}>
      <legend>{t(`Task ${index + 1}`, `المهمة ${n}`)}</legend>
      <div className="routine-task-tools">
        {preview ? <label className="routine-task-select"><input type="checkbox" aria-label={t(`Add task ${index + 1}`, `إضافة المهمة ${n}`)} checked={task.selected} onChange={event => onChange(task.key, { selected: event.target.checked })} />{t("Include this task", "إضافة هذه المهمة")}</label>
          : <span className="field-hint">{t("Task details", "تفاصيل المهمة")}</span>}
        <button className="icon-button" type="button" aria-label={t(`Remove task ${index + 1}`, `إزالة المهمة ${n}`)} disabled={tasks.length === 1} onClick={() => onRemove(task.key)}><Trash2 size={17} aria-hidden="true" /></button>
      </div>
      <label>{t("Title", "العنوان")}<input dir="auto" aria-label={t(`Title ${index + 1}`, `العنوان ${n}`)} value={task.title} maxLength={160} required={!disabled} disabled={disabled} onChange={event => onChange(task.key, { title: event.target.value })} /></label>
      <label>{t("Deadline", "الموعد النهائي")}<input type="time" lang="en-GB" dir="ltr" aria-label={t(`Deadline ${index + 1}`, `الموعد النهائي ${n}`)} value={task.end_time} step={60} required={!disabled} disabled={disabled} onChange={event => onChange(task.key, { end_time: event.target.value })} /></label>
      <button className="routine-detail-toggle" type="button" aria-label={t(`Notes and reminder ${index + 1}`, `ملاحظات وتذكير ${n}`)} aria-expanded={task.expanded} aria-controls={`routine-extra-${task.key}`} disabled={disabled} onClick={() => onChange(task.key, { expanded: !task.expanded })}>{t("Notes and reminder", "الملاحظات والتذكير")}<ChevronDown size={16} aria-hidden="true" /></button>
      {task.expanded && <div className="routine-task-extra" id={`routine-extra-${task.key}`}>
        <label>{t("Notes (optional)", "ملاحظات (اختياري)")}<textarea dir="auto" aria-label={t(`Notes ${index + 1}`, `الملاحظات ${n}`)} value={task.notes} rows={2} maxLength={5000} disabled={disabled} onChange={event => onChange(task.key, { notes: event.target.value })} /></label>
        <label>{t("Reminder (minutes before)", "التذكير (بالدقائق قبل الموعد)")}<input type="number" dir="ltr" aria-label={t(`Reminder ${index + 1}`, `التذكير ${n}`)} min={0} max={10080} step={1} value={task.reminder} disabled={disabled} onChange={event => onChange(task.key, { reminder: event.target.value })} /><span className="field-hint">{t("Leave blank for no reminder. Use 0 for the deadline.", "اتركه فارغًا دون تذكير. أدخل 0 للتذكير في الموعد النهائي.")}</span></label>
      </div>}
    </fieldset>;
  })}</div>;
}

// A new account gets a fresh component before any of its private content paints.
export function RoutineTemplatesPage(props: Props) {
  return <RoutineTemplatesContent key={props.userId} {...props} />;
}

function RoutineTemplatesContent({ userId, zone, today, onApplied, initialDay, onDayConsumed, resetAction }: Props) {
  const { t, locale } = useLanguage();
  const editorForm = useId();
  const previewForm = useId();
  const number = new Intl.NumberFormat(locale);
  const [archived, setArchived] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [list, setList] = useState<{ archived: boolean; templates: RoutineTemplate[]; error: boolean } | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(() => initialDay && initialDay.tasks.length <= 12 ? dayEditor(initialDay) : null);
  const [editorOpen, setEditorOpen] = useState(Boolean(editor));
  const [pickingTasks, setPickingTasks] = useState(false);
  const [dayPicker, setDayPicker] = useState(() => initialDay && initialDay.tasks.length > 12 ? initialDay : null);
  const [pickedTasks, setPickedTasks] = useState<number[]>([]);
  const [confirmation, setConfirmation] = useState<RoutineTemplate | null>(null);
  const [confirmationError, setConfirmationError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [reviews, setReviews] = useState<Record<string, Review>>({});
  const [openReview, setOpenReview] = useState<string | null>(null);
  const mounted = useRef(true);
  const invalid = useRef(false);
  const mutation = useRef(false);
  const loadSequence = useRef(0);
  const requests = useRef(new Set<AbortController>());

  const invalidate = useCallback(() => {
    if (!mounted.current) return;
    invalid.current = true;
    loadSequence.current++;
    requests.current.forEach(request => request.abort());
    setBlocked(true); setList(null); setEditor(null); setEditorOpen(false); setPickingTasks(false); setDayPicker(null); setPickedTasks([]); setConfirmation(null); setReviews({}); setOpenReview(null); setNotice("");
  }, []);

  const requireAccount = useCallback(async () => {
    if (!supabase) throw new Error("Sign in again.");
    const { data, error } = await supabase.auth.getSession();
    if (invalid.current || error || !data.session || data.session.user.id !== userId) throw new AccountChangedError();
    if (!mounted.current) throw new DOMException("Aborted", "AbortError");
  }, [userId]);

  const request = useCallback(async <T,>(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    requests.current.add(controller);
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      await requireAccount();
      if (!supabase || controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const { data, error, status } = await supabase.rpc(name, args).abortSignal(controller.signal);
      await requireAccount();
      if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (error) throw new RpcFailure(error.message, error.code, status);
      return data as T;
    } finally { window.clearTimeout(timer); signal?.removeEventListener("abort", abort); requests.current.delete(controller); }
  }, [requireAccount]);

  const loadChoices = useCallback(async (query: string, before: RoutineTaskChoice | null, signal: AbortSignal) => {
    try {
      return await request<RoutineTaskChoices>("routine_task_choices", {
        p_search: query, p_timezone: zone, p_before_end: before?.ends_at ?? null, p_before_id: before?.id ?? null, p_expected_user: userId,
      }, signal);
    } catch (error) {
      if (error instanceof AccountChangedError) invalidate();
      throw error;
    }
  }, [invalidate, request, userId, zone]);

  useEffect(() => {
    mounted.current = true;
    const subscription = supabase?.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || session && session.user.id !== userId) invalidate();
    });
    return () => {
      mounted.current = false;
      requests.current.forEach(request => request.abort());
      subscription?.data.subscription.unsubscribe();
    };
  }, [userId, invalidate]);

  useEffect(() => { if (initialDay) onDayConsumed?.(); }, [initialDay, onDayConsumed]);

  useEffect(() => {
    if (blocked) return;
    const sequence = ++loadSequence.current;
    setList(null);
    request<RoutineTemplate[]>("routine_templates", { p_archived: archived }).then(templates => {
      if (!Array.isArray(templates)) throw new Error("Invalid routine list");
      if (mounted.current && sequence === loadSequence.current && !invalid.current) setList({ archived, templates, error: false });
    }).catch(error => {
      if (error instanceof AccountChangedError) { invalidate(); return; }
      if (mounted.current && sequence === loadSequence.current && !invalid.current) setList({ archived, templates: [], error: true });
    });
    return () => { loadSequence.current++; };
  }, [archived, blocked, refresh, request, invalidate]);

  function updateEditor(key: string, changes: Partial<TaskDraft>) {
    if (mutation.current) return;
    setEditor(previous => previous && ({ ...previous, error: "", tasks: previous.tasks.map(task => task.key === key ? { ...task, ...changes } : task) }));
  }

  function startEditor(template?: RoutineTemplate) {
    if (busy || invalid.current) return;
    if (template) setEditor({ id: template.id, name: template.name, tasks: template.tasks.map(draftTask), fresh: false, error: "" });
    else setEditor(previous => previous?.fresh ? previous : { id: crypto.randomUUID(), name: "", tasks: [draftTask()], fresh: true, error: "" });
    setEditorOpen(true); setNotice("");
  }

  function closeEditor() {
    setEditorOpen(false);
    setPickingTasks(false);
    setEditor(previous => previous?.day ? null : previous);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || mutation.current || invalid.current) return;
    const draft = editor;
    const tasks = draft.tasks.map(cleanTask);
    if (!draft.name.trim() || draft.name.trim().length > 100 || tasks.length < 1 || tasks.some(task => !task)) {
      setEditor(previous => previous && ({ ...previous, error: t("Check the routine name, task titles, deadlines and reminders.", "راجع اسم الروتين وعناوين المهام ومواعيدها النهائية والتذكيرات.") }));
      return;
    }
    mutation.current = true; setBusy(true);
    setEditor(previous => previous && ({ ...previous, error: "" }));
    try {
      await trackSave(`routine_template_save:${draft.id}`, () => request<RoutineTemplate>("routine_template_save", { p_id: draft.id, p_name: draft.name.trim(), p_tasks: tasks, p_expected_user: userId }));
      if (!mounted.current || invalid.current) return;
      setEditorOpen(false); setEditor(null); setArchived(false); setRefresh(value => value + 1);
      setNotice(t("Routine saved.", "حُفظ الروتين."));
    } catch (error) {
      if (error instanceof AccountChangedError) { invalidate(); return; }
      if (mounted.current && !invalid.current) setEditor(previous => previous && ({ ...previous, error: t("Could not confirm the save. Check your connection and save this draft again.", "تعذّر تأكيد الحفظ. تحقّق من اتصالك واحفظ هذه المسودة مجددًا.") }));
    } finally { mutation.current = false; if (mounted.current) setBusy(false); }
  }

  async function archive() {
    if (!confirmation || mutation.current || invalid.current) return;
    const template = confirmation;
    mutation.current = true; setBusy(true); setConfirmationError("");
    try {
      await trackSave(`routine_template_archive:${template.id}`, () => request<void>("routine_template_archive", { p_id: template.id, p_archived: !template.archived, p_expected_user: userId }));
      if (!mounted.current || invalid.current) return;
      setConfirmation(null); setRefresh(value => value + 1);
      setNotice(template.archived ? t("Routine restored.", "استُعيد الروتين.") : t("Routine archived.", "أُرشف الروتين."));
    } catch (error) {
      if (error instanceof AccountChangedError) { invalidate(); return; }
      if (mounted.current && !invalid.current) setConfirmationError(t("Could not confirm the change. Check your connection and try again.", "تعذّر تأكيد التغيير. تحقّق من اتصالك وحاول مجددًا."));
    } finally { mutation.current = false; if (mounted.current) setBusy(false); }
  }

  function openPreview(template: RoutineTemplate) {
    if (busy || invalid.current) return;
    setReviews(previous => {
      const existing = previous[template.id];
      if (existing && existing.state !== "added" && (existing.submitted || existing.template.updated_at === template.updated_at)) return previous;
      return { ...previous, [template.id]: { requestId: crypto.randomUUID(), template, day: today, timezone: zone, tasks: template.tasks.map(draftTask), submitted: null, state: "editing", count: 0, error: "" } };
    });
    setOpenReview(template.id);
  }

  const review = openReview ? reviews[openReview] : null;
  const selectedTasks = review?.tasks.filter(task => task.selected) ?? [];
  function changeReview(changes: Partial<Review>) {
    if (!openReview || mutation.current) return;
    setReviews(previous => previous[openReview]?.submitted ? previous : { ...previous, [openReview]: { ...previous[openReview], ...changes, error: "" } });
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!openReview || !review || mutation.current || review.state === "added" || invalid.current) return;
    const id = openReview, current = review;
    const selected = current.tasks.filter(task => task.selected).map(cleanTask);
    const date = new Date(`${current.day}T12:00:00Z`);
    if (!current.submitted && (!selected.length || selected.some(task => !task) || !/^\d{4}-\d{2}-\d{2}$/.test(current.day) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== current.day || current.day < "1900-01-01" || current.day > lastDay(today))) {
      setReviews(previous => ({ ...previous, [id]: { ...previous[id], error: t("Select at least one task and check its title, deadline and reminder. Choose a real date within the next year.", "اختر مهمة واحدة على الأقل وراجع عنوانها وموعدها النهائي وتذكيرها. اختر تاريخًا صحيحًا خلال سنة قادمة.") } }));
      return;
    }
    // Preserve the first approved UUID and payload even if the response is lost.
    const submitted: RoutineApplyInput = current.submitted ?? { p_request: current.requestId, p_template: current.template.id, p_day: current.day, p_timezone: current.timezone, p_tasks: selected as RoutineTask[], p_expected_user: userId };
    mutation.current = true; setBusy(true);
    setReviews(previous => ({ ...previous, [id]: { ...previous[id], submitted, state: "adding", error: "" } }));
    try {
      await trackSave(`routine_template_apply:${submitted.p_request}`, async () => {
        const result = await request<RoutineApplyResult>("routine_template_apply", submitted);
        if (!result || !Number.isInteger(result.count) || result.count !== submitted.p_tasks.length || !Array.isArray(result.created_ids) || result.created_ids.length !== result.count || new Set(result.created_ids).size !== result.count || result.created_ids.some(value => typeof value !== "string") || typeof result.already_applied !== "boolean") throw new Error("Invalid routine application result");
        if (!mounted.current || invalid.current) return;
        setReviews(previous => ({ ...previous, [id]: { ...previous[id], state: "added", count: result.count, error: "" } }));
        try { await onApplied(); }
        catch {
          if (mounted.current && !invalid.current) setReviews(previous => ({ ...previous, [id]: { ...previous[id], error: t("Tasks were added. Reopen Home to refresh your planner.", "أُضيفت المهام. أعد فتح الصفحة الرئيسية لتحديث مخططك.") } }));
        }
      });
    } catch (error) {
      if (error instanceof AccountChangedError) { invalidate(); return; }
      if (!mounted.current || invalid.current) return;
      const rejected = !current.submitted && error instanceof RpcFailure && (error.status === 413 || error.status === 400 && error.code === "22023");
      setReviews(previous => ({ ...previous, [id]: { ...previous[id], submitted: rejected ? null : submitted, state: rejected ? "editing" : "uncertain", error: rejected
        ? error instanceof RpcFailure && error.status === 413
          ? t("This routine is too large. Shorten task notes or select fewer tasks, then try again.", "هذا الروتين كبير جدًا. اختصر ملاحظات المهام أو حدّد مهام أقل ثم حاول مجددًا.")
          : t("No tasks were added. Check the date, titles, deadlines and reminders, then try again.", "لم تُضف أي مهمة. راجع التاريخ والعناوين والمواعيد النهائية والتذكيرات ثم حاول مجددًا.")
        : t("We could not confirm whether the tasks were added. Retry these same tasks to check safely. Their details are locked to prevent duplicates.", "لم نتمكن من تأكيد إضافة المهام. أعد محاولة المهام نفسها للتحقّق بأمان. قُفلت تفاصيلها لمنع التكرار.") } }));
    } finally { mutation.current = false; if (mounted.current) setBusy(false); }
  }

  const result = list?.archived === archived ? list : null;
  return <div className="routine-templates-page">
    <div className="page-heading routine-templates-heading"><div><h1>{t("Routines", "الروتينات")}</h1><p>{t("Keep a useful set of tasks ready for another day.", "احتفظ بمجموعة مهام مفيدة ليوم آخر.")}</p></div>
      <div className="button-group">{resetAction}<button className="button primary" type="button" disabled={busy || blocked} onClick={() => startEditor()}><Plus aria-hidden="true" />{t("Create routine", "إنشاء روتين")}</button></div>
    </div>
    {blocked ? <div className="panel load-error" role="alert"><p>{t("Your account changed. Reload the page to open your routines.", "تغيّر حسابك. أعد تحميل الصفحة لفتح روتيناتك.")}</p><button type="button" className="button secondary" onClick={() => window.location.reload()}>{t("Reload page", "إعادة تحميل الصفحة")}</button></div> : <>
      <div className="routine-library-tools"><div className="segmented" aria-label={t("Routine collection", "مجموعة الروتينات")}><button type="button" aria-pressed={!archived} disabled={busy} onClick={() => setArchived(false)}>{t("Active routines", "الروتينات النشطة")}</button><button type="button" aria-pressed={archived} disabled={busy} onClick={() => setArchived(true)}>{t("Archived routines", "الروتينات المؤرشفة")}</button></div><button type="button" className="icon-button" aria-label={t("Refresh routines", "تحديث الروتينات")} disabled={busy || !result} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={18} aria-hidden="true" /></button></div>
      {notice && <p className="form-note routine-notice" role="status">{notice}</p>}
      {!result ? <p className="loading" role="status">{t("Loading routines…", "جارٍ تحميل الروتينات…")}</p> : result.error ? <div className="panel load-error" role="alert"><p>{t("Could not load your routines. Check your connection and try again.", "تعذّر تحميل روتيناتك. تحقّق من اتصالك وحاول مجددًا.")}</p><button className="button secondary" type="button" onClick={() => setRefresh(value => value + 1)}>{t("Try again", "المحاولة مجددًا")}</button></div> : result.templates.length ? <ul className="routine-template-grid">{result.templates.map(template => <li className="panel routine-template-card" key={template.id}>
        <div className="routine-template-title"><span className="routine-template-symbol"><ListChecks size={23} aria-hidden="true" /></span><div><h2 dir="auto">{template.name}</h2><p>{t(`${template.tasks.length} ${template.tasks.length === 1 ? "task" : "tasks"}`, `${number.format(template.tasks.length)} من المهام`)}</p></div></div>
        <ul className="routine-template-summary">{template.tasks.slice(0, 3).map((task, index) => <li key={index}><span dir="auto">{task.title}</span><time dir="ltr">{task.end_time.slice(0, 5)}</time></li>)}{template.tasks.length > 3 && <li className="routine-more">{t(`And ${template.tasks.length - 3} more`, `و${number.format(template.tasks.length - 3)} مهام أخرى`)}</li>}</ul>
        <div className="routine-template-actions">{template.archived ? <button type="button" className="button secondary" aria-label={t(`Restore routine: ${template.name}`, `استعادة الروتين: ${template.name}`)} disabled={busy} onClick={() => { setConfirmation(template); setConfirmationError(""); }}><RotateCcw size={17} aria-hidden="true" />{t("Restore", "استعادة")}</button> : <>
          <button type="button" className="button primary" disabled={busy} onClick={() => openPreview(template)}>{reviews[template.id]?.submitted && reviews[template.id]?.state !== "added" ? t("Resume adding tasks", "متابعة إضافة المهام") : t("Add to a day", "إضافة إلى يوم")}</button>
          <div><button className="icon-button" type="button" aria-label={t(`Edit routine: ${template.name}`, `تعديل الروتين: ${template.name}`)} disabled={busy} onClick={() => startEditor(template)}><Pencil size={18} aria-hidden="true" /></button><button className="icon-button" type="button" aria-label={t(`Archive routine: ${template.name}`, `أرشفة الروتين: ${template.name}`)} disabled={busy || !!reviews[template.id]?.submitted && reviews[template.id].state !== "added"} onClick={() => { setConfirmation(template); setConfirmationError(""); }}><Archive size={18} aria-hidden="true" /></button></div>
        </>}</div>
      </li>)}</ul> : <div className="panel routine-templates-empty"><Empty icon={archived ? Archive : ListChecks} title={archived ? t("No archived routines", "لا توجد روتينات مؤرشفة") : t("A routine worth keeping", "روتين يستحق الاحتفاظ به")} detail={archived ? t("Routines you archive will stay here until you restore them.", "ستبقى الروتينات التي تؤرشفها هنا حتى تستعيدها.") : t("Save tasks you often use together, then choose a day whenever you need them.", "احفظ المهام التي تستخدمها معًا، ثم اختر يومًا عندما تحتاج إليها.")} /></div>}
      <p className="routine-privacy">{t("Saved privately in your account. Adding a routine creates ordinary tasks for the day you choose.", "محفوظة بشكل خاص في حسابك. تُضاف مهام عادية إلى اليوم الذي تختاره.")}</p>
    </>}
    {dayPicker && !blocked && <Dialog title={t("Choose tasks for the routine", "اختر مهام الروتين")} onClose={() => setDayPicker(null)}>
      <div className="form">
        <p>{t("Choose tasks from this day.", "اختر المهام من هذا اليوم.")}</p>
        <ul className="routine-day-options">{dayPicker.tasks.map((task, index) => <li key={index}>
          <label><input type="checkbox" checked={pickedTasks.includes(index)} onChange={event => {
            const checked = event.target.checked;
            setPickedTasks(previous => checked ? [...previous, index] : previous.filter(value => value !== index));
          }} /><span dir="auto">{task.title}</span><time dir="ltr">{task.end_time}</time></label>
        </li>)}</ul>
        <div className="routine-dialog-actions">
          <button type="button" className="button secondary" onClick={() => setDayPicker(null)}>{t("Cancel", "إلغاء")}</button>
          <button type="button" className="button primary" disabled={pickedTasks.length === 0} onClick={() => {
            setEditor(dayEditor({ day: dayPicker.day, tasks: dayPicker.tasks.filter((_, index) => pickedTasks.includes(index)) }));
            setDayPicker(null); setEditorOpen(true);
          }}>{t("Review tasks", "مراجعة المهام")}</button>
        </div>
      </div>
    </Dialog>}
    {editorOpen && editor && !blocked && <Dialog title={editor.fresh ? t("Create routine", "إنشاء روتين") : t("Edit routine", "تعديل الروتين")} onClose={closeEditor} dismissible={!busy} footer={<>
      {editor.error && <p className="form-error" role="alert">{editor.error}</p>}
      <div className="routine-dialog-actions"><button className="button secondary" type="button" disabled={busy} onClick={closeEditor}>{t("Cancel", "إلغاء")}</button><button className="button primary" type="submit" form={editorForm} disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Save routine", "حفظ الروتين")}</button></div>
    </>}><form id={editorForm} className="form routine-editor" onSubmit={save}>
      <label>{t("Routine name", "اسم الروتين")}<input dir="auto" value={editor.name} maxLength={100} required autoFocus disabled={busy} onChange={event => setEditor(previous => previous && ({ ...previous, name: event.target.value, error: "" }))} /></label>
      {editor.day ? <p className="field-hint">{t("Copied from", "المهام من")} <time dateTime={editor.day}>{formatDate(editor.day, { weekday: "long", month: "short", day: "numeric" }, locale)}</time></p>
        : <p className="field-hint">{t("Choose saved tasks or enter your own. Review their details before saving.", "اختر مهام محفوظة أو أضف مهامك. راجع تفاصيلها قبل الحفظ.")}</p>}
      <button className="button secondary routine-add-task" type="button" disabled={busy} onClick={() => setPickingTasks(true)}>
        <ListChecks aria-hidden="true" />{t("Choose tasks", "اختيار المهام")}
      </button>
      <TaskFields tasks={editor.tasks} locked={busy} preview={false} onChange={updateEditor}
        onRemove={key => setEditor(previous => previous && ({ ...previous, tasks: previous.tasks.filter(task => task.key !== key) }))} />
      <button className="button secondary routine-add-task" type="button" disabled={busy} onClick={() => setEditor(previous => previous && ({ ...previous, tasks: [...previous.tasks, draftTask()] }))}><Plus aria-hidden="true" />{t("Add another task", "إضافة مهمة أخرى")}</button>
    </form></Dialog>}
    {editorOpen && pickingTasks && editor && !blocked && <RoutineTaskPicker load={loadChoices}
      includedIds={new Set(editor.tasks.flatMap(task => task.sourceId ? [task.sourceId] : []))}
      onClose={() => setPickingTasks(false)} onSelect={tasks => {
      setEditor(previous => {
        if (!previous || mutation.current || invalid.current) return previous;
        const existing = previous.tasks.filter(task => task.title.trim() || task.notes.trim() || task.reminder !== "" || task.end_time !== "09:00");
        const sources = new Set(existing.map(task => task.sourceId));
        const additions = tasks.filter(task => !sources.has(task.id)).map(task => ({ ...draftTask(task), sourceId: task.id }));
        return { ...previous, error: "", tasks: [...existing, ...additions] };
      });
      setPickingTasks(false);
    }} />}
    {confirmation && !blocked && <Dialog title={confirmation.archived ? t("Restore routine?", "استعادة الروتين؟") : t("Archive routine?", "أرشفة الروتين؟")} onClose={() => setConfirmation(null)} dismissible={!busy}><div className="form routine-confirmation"><p>{confirmation.archived ? t("Make this routine available to add to a day again?", "هل تريد إتاحة هذا الروتين للإضافة إلى يوم مجددًا؟") : t("Move this routine to your archive? Tasks already added to your planner will stay there.", "هل تريد نقل هذا الروتين إلى الأرشيف؟ ستبقى المهام التي أضفتها إلى مخططك.")}</p><strong dir="auto">{confirmation.name}</strong>{confirmationError && <p className="form-error" role="alert">{confirmationError}</p>}<div className="routine-dialog-actions"><button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmation(null)}>{confirmation.archived ? t("Cancel", "إلغاء") : t("Keep routine", "الاحتفاظ بالروتين")}</button><button className="button primary" type="button" disabled={busy} onClick={() => void archive()}>{busy ? t("Saving…", "جارٍ الحفظ…") : confirmation.archived ? t("Restore routine", "استعادة الروتين") : t("Archive routine", "أرشفة الروتين")}</button></div></div></Dialog>}
    {review && !blocked && <Dialog title={t("Add routine to a day", "إضافة الروتين إلى يوم")} onClose={() => setOpenReview(null)} dismissible={review.state !== "adding"} footer={<>
      {review.error && <p className="form-error" role="alert">{review.error}</p>}
      <p className="routine-selection-count" role="status">{review.state === "added"
        ? t(`${review.count} ${review.count === 1 ? "task" : "tasks"} added.`, `أُضيفت ${number.format(review.count)} من المهام.`)
        : t(`${selectedTasks.length} ${selectedTasks.length === 1 ? "task" : "tasks"} selected`, `المهام المحددة: ${number.format(selectedTasks.length)}`)}</p>
      <div className="routine-dialog-actions"><button className="button secondary" type="button" disabled={review.state === "adding"} onClick={() => setOpenReview(null)}>{review.submitted ? t("Close", "إغلاق") : t("Cancel", "إلغاء")}</button>{review.state !== "added" && <button className="button primary" type="submit" form={previewForm} disabled={review.state === "adding" || !selectedTasks.length}>{review.state === "adding" ? t("Adding tasks…", "جارٍ إضافة المهام…") : review.submitted ? t("Retry same tasks", "إعادة محاولة المهام نفسها") : t("Add selected tasks", "إضافة المهام المحددة")}</button>}</div>
    </>}><form id={previewForm} className="form routine-preview" onSubmit={apply}>
      <div className="routine-preview-name"><ListChecks size={22} aria-hidden="true" /><strong dir="auto">{review.template.name}</strong></div>
      <label>{t("Date", "التاريخ")}<input type="date" lang="en-GB" dir="ltr" min="1900-01-01" max={lastDay(today)} value={review.day} required disabled={!!review.submitted} onChange={event => changeReview({ day: event.target.value })} /></label>
      <p className="field-hint">{t("Time zone:", "المنطقة الزمنية:")} <span dir="ltr">{review.timezone}</span></p>
      {selectedTasks.length > 0 && <details className="routine-deadlines" open={review.tasks.length <= 4}>
        <summary>{t("Selected deadlines", "المواعيد النهائية المحددة")}</summary>
        <ul aria-label={t("Selected deadlines", "المواعيد النهائية المحددة")}>
          {selectedTasks.map(task => <li key={task.key}>
            <span dir="auto">{task.title.trim() || t("Untitled task", "مهمة بلا عنوان")}</span>
            {task.end_time ? <time dir="ltr">{task.end_time}</time> : <small>{t("Choose a time", "اختر وقتًا")}</small>}
          </li>)}
        </ul>
      </details>}
      <TaskFields tasks={review.tasks} locked={!!review.submitted} preview onChange={(key, changes) => changeReview({ tasks: review.tasks.map(task => task.key === key ? { ...task, ...changes } : task) })} onRemove={key => changeReview({ tasks: review.tasks.filter(task => task.key !== key) })} />
    </form></Dialog>}
  </div>;
}
