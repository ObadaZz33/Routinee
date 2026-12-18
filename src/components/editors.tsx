"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Dialog } from "./primitives";
import { errorText } from "@/lib/supabase";
import { timeZones, weekdays, type Goal, type Item, type Kind, type Repeat, type Scope } from "@/lib/model";
import { useLanguage } from "@/components/language";

function str(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}

export function ZoneField({ value }: { value: string }) {
  const { t } = useLanguage();
  return <label>{t("Time zone", "المنطقة الزمنية")}
    <select aria-label={t("Time zone", "المنطقة الزمنية")} name="timezone" dir="ltr" defaultValue={value} required>
      {timeZones(value).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
    </select>
  </label>;
}

export function ItemEditor({ kind, item, date, zone, goals, onClose, onSave, onDelete }: {
  kind: Kind; item?: Item; date: string; zone: string; goals: Goal[]; onClose: () => void;
  onSave: (scope: Scope, data: Record<string, unknown>) => Promise<void>;
  onDelete: (scope: Scope) => Promise<void>;
}) {
  const { t, locale, translate } = useLanguage();
  const formId = useId();
  const reminderHelpId = useId();
  const more = useRef<HTMLDetailsElement>(null);
  const [scope, setScope] = useState<Scope>("one");
  const [repeat, setRepeat] = useState<Repeat>(item?.repeat ?? "none");
  const [goalId, setGoalId] = useState(item?.goal_id ?? "");
  const [reminder, setReminder] = useState(String(item ? item.reminder ?? "" : 15));
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const event = kind === "event";
  const kindLabel = event ? "حدث" : "مهمة";
  const title = t(`${item ? "Edit" : "Add"} ${kind}`, `${item ? "تعديل" : "إضافة"} ${kindLabel}`);
  const hasSeries = !!item && item.repeat !== "none";
  const canEditRepeat = !hasSeries || scope === "series";
  const validationMessage = (message: string) => {
    if (message === "Choose at least one weekday.") return t(message, "اختر يومًا واحدًا على الأقل من أيام الأسبوع.");
    if (message === "Choose an end time different from the start time.") return t(message, "اختر وقت انتهاء مختلفًا عن وقت البدء.");
    if (message === "Start time must be before the deadline.") return t(message, "يجب أن يسبق وقت البدء الموعد النهائي.");
    return translate(message);
  };

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const days = form.getAll("weekdays").map(Number);
      if (canEditRepeat && repeat === "weekly" && !days.length) {
        if (more.current) more.current.open = true;
        throw new Error("Choose at least one weekday.");
      }
      const start = str(form, "start_time");
      const end = str(form, "end_time");
      if (event && start === end) throw new Error("Choose an end time different from the start time.");
      if (!event && start && start > end) {
        if (more.current) more.current.open = true;
        throw new Error("Start time must be before the deadline.");
      }
      const reminder = str(form, "reminder");
      await onSave(scope, {
        kind, title: str(form, "title"), date: str(form, "date"),
        start_time: start || null, end_time: end, timezone: str(form, "timezone") || item?.timezone || zone,
        notes: str(form, "notes") || null, location: str(form, "location") || null,
        category: str(form, "category") || null, reminder: reminder ? Number(reminder) : null,
        repeat, weekdays: canEditRepeat ? days : item?.weekdays ?? [], repeat_until: canEditRepeat
          ? str(form, "repeat_until") || null
          : item?.repeat_until ?? null,
        goal_id: goalId || null, goal_amount: goalId ? Number(str(form, "goal_amount")) : null,
      });
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    setError("");
    try { await onDelete(scope); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  const startField = <label>{event ? t("Start time", "وقت البدء") : t("Start time (optional)", "وقت البدء (اختياري)")}
    <input type="time" lang="en-GB" dir="ltr" name="start_time" defaultValue={item?.start_time?.slice(0, 5) ?? (event ? "09:00" : "")} required={event} />
  </label>;
  const endField = <label>{event ? t("End time", "وقت الانتهاء") : t("Deadline", "الموعد النهائي")}
    <input type="time" lang="en-GB" dir="ltr" name="end_time" defaultValue={item?.end_time.slice(0, 5) ?? (event ? "10:00" : "17:00")} required />
  </label>;
  const detailFields = <>
      {!event && startField}
      {(!item || !hasSeries || scope === "series") && <ZoneField value={item?.timezone ?? zone} />}
      {event && <div className="form-grid">
        <label>{t("Category", "الفئة")}
          <select name="category" defaultValue={item?.category ?? "Other"}>
            <option value="Other">{t("Other", "أخرى")}</option><option value="Course">{t("Course", "دورة تعليمية")}</option><option value="Appointment">{t("Appointment", "موعد")}</option><option value="Personal">{t("Personal", "شخصي")}</option><option value="Work">{t("Work", "عمل")}</option>
          </select>
        </label>
        <label>{t("Location or meeting link", "المكان أو رابط الاجتماع")}<input name="location" dir="auto" defaultValue={item?.location ?? ""} maxLength={500} /></label>
      </div>}
      <label>{t("Notes (optional)", "ملاحظات (اختياري)")}<textarea name="notes" dir="auto" rows={2} defaultValue={item?.notes ?? ""} maxLength={4000} /></label>
      <label>{t("Reminder (minutes before)", "التذكير (بالدقائق قبل الموعد)")}
        <input type="number" min={0} max={10080} step={1} name="reminder"
          value={reminder} onChange={(e) => setReminder(e.target.value)} aria-describedby={reminderHelpId} />
        <span className="field-hint" id={reminderHelpId}>{t("Leave blank to turn this reminder off. Enter 0 for the scheduled time.", "اتركه فارغًا لإيقاف هذا التذكير. أدخل 0 للتذكير في وقت الموعد نفسه.")}</span>
      </label>
      {canEditRepeat && <>
        <label>{t("Repeat", "التكرار")}
          <select aria-label={t("Repeat", "التكرار")} value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>
            <option value="none">{t("Does not repeat", "لا يتكرر")}</option>
            {!event && <option value="daily">{t("Daily", "يوميًا")}</option>}
            <option value="weekly">{t("Selected weekdays", "أيام محددة من الأسبوع")}</option>
          </select>
        </label>
        {repeat === "weekly" && <fieldset className="weekday-fields">
          <legend>{t("Repeat on", "يتكرر في")}</legend>
          {weekdays.map((day, index) => <label key={day}>
            <input type="checkbox" name="weekdays" value={index + 1} defaultChecked={item?.weekdays?.includes(index + 1)} />
            <span>{new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, index + 1)))}</span>
          </label>)}
        </fieldset>}
        {repeat !== "none" && <label>{t("Repeat until (optional)", "يتكرر حتى (اختياري)")}<input type="date" lang="en-GB" dir="ltr" name="repeat_until" defaultValue={item?.repeat_until ?? ""} /></label>}
      </>}
      {!event && goals.length > 0 && <div className="form-grid">
        <label>{t("Goal", "الهدف")}
          <select value={goalId} onChange={(e) => setGoalId(e.target.value)} disabled={!!item?.completed_at}>
            <option value="">{t("No linked goal", "دون هدف مرتبط")}</option>
            {goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select>
        </label>
        {goalId && <label>{t("Contribution", "المساهمة")}
          <input type="number" min="0.01" max="1000000000" step="any" name="goal_amount" defaultValue={item?.goal_amount ?? "1"} required readOnly={!!item?.completed_at} />
        </label>}
      </div>}
  </>;
  const reminderSummary = !reminder ? t("Reminder off", "التذكير متوقف") : Number(reminder) === 0
    ? t("Reminder at the deadline", "تذكير عند حلول الموعد النهائي")
    : t(`Reminder ${reminder} min before`, `تذكير قبل الموعد بـ ${new Intl.NumberFormat(locale).format(Number(reminder))} دقيقة`);

  return <Dialog title={title} onClose={onClose} dismissible={!busy} footer={<>
      {error && <p className="form-error" role="alert">{validationMessage(error)}</p>}
      {deleting && <p className="form-error" role="alert">{t(`Delete ${scope === "series" ? `the entire ${kind} series` : `this ${kind}`}?`, scope === "series" ? `هل تريد حذف سلسلة ${event ? "الأحداث" : "المهام"} كاملة؟` : `هل تريد حذف ${event ? "هذا الحدث" : "هذه المهمة"}؟`)}</p>}
      <div className="form-actions">
        {item && (deleting
          ? <button type="button" className="button danger" onClick={remove} disabled={busy}>{t("Confirm deletion", "تأكيد الحذف")}</button>
          : <button type="button" className="button danger-quiet" onClick={() => setDeleting(true)} disabled={busy}><Trash2 /> {t(`Delete ${kind}`, `حذف ${kindLabel}`)}</button>)}
        <button type="submit" form={formId} className="button primary" disabled={busy}>{busy ? t("Saving…", "جارٍ الحفظ…") : t(`Save ${kind}`, `حفظ ${kindLabel}`)}</button>
      </div>
    </>}>
    <form id={formId} className="form" onSubmit={save} onInvalidCapture={(e) => {
      if (more.current?.contains(e.target as Node)) more.current.open = true;
    }}>
      {hasSeries && <label>{t("Apply changes to", "تطبيق التغييرات على")}
        <select value={scope} onChange={(e) => { setScope(e.target.value as Scope); setDeleting(false); }}>
          <option value="one">{t("This occurrence", "هذا التكرار فقط")}</option><option value="series">{t("Entire series", "السلسلة كاملة")}</option>
        </select>
      </label>}
      <label>{t("Title", "العنوان")}<input name="title" dir="auto" defaultValue={item?.title} maxLength={140} required autoFocus /></label>
      <label>{t("Date", "التاريخ")}<input type="date" lang="en-GB" dir="ltr" name="date" defaultValue={item?.date ?? date} required /></label>
      {event ? <><div className="form-grid">{startField}{endField}</div>{detailFields}</> : <>
        {endField}
        <details className="task-more" ref={more}>
          <summary><span>{t("More options", "خيارات إضافية")}</span><span className="task-reminder-default">{reminderSummary}</span></summary>
          <div className="task-more-fields">{detailFields}</div>
        </details>
      </>}
    </form>
  </Dialog>;
}

export function GoalEditor({ goal, onClose, onSave }: {
  goal?: Goal; onClose: () => void; onSave: (data: Record<string, unknown>) => Promise<void>;
}) {
  const { t, translate } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await onSave({
        title: str(form, "title"), target: Number(str(form, "target")), unit: str(form, "unit"),
        current: Number(str(form, "current")), target_date: str(form, "target_date") || null,
      });
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  return <Dialog title={goal ? t("Update goal", "تحديث الهدف") : t("Add goal", "إضافة هدف")} onClose={onClose}>
    <form className="form" onSubmit={save}>
      <label>{t("Goal title", "عنوان الهدف")}<input name="title" defaultValue={goal?.title} maxLength={140} required autoFocus /></label>
      <div className="form-grid">
        <label>{t("Target", "القيمة المستهدفة")}<input type="number" name="target" min="0.01" max="1000000000" step="any" defaultValue={goal?.target} required /></label>
        <label>{t("Unit", "الوحدة")}<input name="unit" defaultValue={goal?.unit} maxLength={32} placeholder={t("hours, workouts, pages", "ساعات، تمارين، صفحات")} required /></label>
      </div>
      <label>{t("Current value", "القيمة الحالية")}<input type="number" name="current" min="0" max="1000000000" step="any" defaultValue={goal?.current ?? 0} required /></label>
      <label>{t("Target date (optional)", "التاريخ المستهدف (اختياري)")}<input type="date" lang="en-GB" dir="ltr" name="target_date" defaultValue={goal?.target_date ?? ""} /></label>
      {error && <p className="form-error" role="alert">{translate(error)}</p>}
      <div className="form-actions"><button className="button primary" disabled={busy}>{!goal && <Plus />}{busy ? t("Saving…", "جارٍ الحفظ…") : t("Save goal", "حفظ الهدف")}</button></div>
    </form>
  </Dialog>;
}
