"use client";

import { useEffect, useState } from "react";
import type { RoutineTaskChoice, RoutineTaskChoices } from "@/lib/routines";
import { formatDate } from "@/lib/model";
import { useLanguage } from "./language";
import { Dialog } from "./primitives";

type Result = {
  query: string;
  before: RoutineTaskChoice | null;
  next: RoutineTaskChoice | null;
  tasks: RoutineTaskChoice[];
  attempt: number;
  failed: boolean;
};

export function RoutineTaskPicker({ load, onSelect, onClose, includedIds }: {
  load: (query: string, before: RoutineTaskChoice | null, signal: AbortSignal) => Promise<RoutineTaskChoices>;
  onSelect: (tasks: RoutineTaskChoice[]) => void;
  onClose: () => void;
  includedIds: Set<string>;
}) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale);
  const [search, setSearch] = useState("");
  const [before, setBefore] = useState<RoutineTaskChoice | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [selected, setSelected] = useState<Map<string, RoutineTaskChoice>>(() => new Map());
  const query = search.trim();
  const current = result?.query === query ? result : null;
  const loading = !current || current.before !== before || current.attempt !== attempt;
  const tasks = current?.tasks ?? [];
  const available = tasks.filter(task => !includedIds.has(task.id));
  const allShownSelected = available.length > 0 && available.every(task => selected.has(task.id));
  const showAction = before !== null || attempt > 0 || !!(current?.next || current?.failed);
  const canContinue = !loading && !!(current?.next || current?.failed);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const page = await load(query, before, controller.signal);
        if (controller.signal.aborted) return;
        setResult(previous => {
          const earlier = before && previous?.query === query ? previous.tasks : [];
          const seen = new Set(earlier.map(task => task.id));
          const appended = page.tasks.filter(task => !seen.has(task.id));
          return { query, before, attempt, failed: false, tasks: [...earlier, ...appended],
            next: page.has_more ? page.tasks.at(-1) ?? null : null };
        });
      } catch {
        if (controller.signal.aborted) return;
        setResult(previous => ({ query, before, attempt, failed: true, next: null,
          tasks: before && previous?.query === query ? previous.tasks : [] }));
      }
    }, query && !before ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [attempt, before, load, query]);

  return <Dialog title={t("Choose tasks", "اختيار المهام")} onClose={onClose}
    footer={<>
      <p className="routine-selection-count" role="status">{t(
        `${selected.size} ${selected.size === 1 ? "task" : "tasks"} selected`, `المهام المحددة: ${number.format(selected.size)}`
      )}</p>
      <div className="routine-dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>{t("Cancel", "إلغاء")}</button>
      <button type="button" className="button primary" disabled={!selected.size} onClick={() => onSelect([...selected.values()])}>
        {t("Add selected tasks", "إضافة المهام المحددة")}
      </button>
    </div></>}>
    <div className="form routine-choice-form">
      <label>{t("Search tasks", "البحث عن المهام")}
        <input type="search" dir="auto" value={search} maxLength={160} onChange={event => {
          const value = event.target.value;
          if (value.trim() !== query) {
            setBefore(null);
            setAttempt(0);
          }
          setSearch(value);
        }} />
      </label>
      {available.length > 0 && <label className="routine-choice-all">
        <input type="checkbox" checked={allShownSelected} onChange={event => {
          const checked = event.target.checked;
          setSelected(previous => {
            const next = new Map(previous);
            for (const task of available) {
              if (checked) next.set(task.id, task);
              else next.delete(task.id);
            }
            return next;
          });
        }} />{t("Select all shown", "تحديد كل المهام الظاهرة")}
      </label>}
      {tasks.length > 0 && <ul className="routine-choice-list" aria-label={t("Saved tasks", "المهام المحفوظة")}>
        {tasks.map(task => <li key={task.id}>
          <label className="routine-choice">
            <input type="checkbox" checked={includedIds.has(task.id) || selected.has(task.id)} disabled={includedIds.has(task.id)}
              onChange={event => {
                const checked = event.target.checked;
                setSelected(previous => {
                  const next = new Map(previous);
                  if (checked) next.set(task.id, task);
                  else next.delete(task.id);
                  return next;
                });
              }} />
            <span className="routine-choice-content">
            <strong dir="auto">{task.title}</strong>
            <span><time dateTime={task.date}>{formatDate(task.date, { month: "short", day: "numeric", year: "numeric" }, locale)}</time>
              <time dir="ltr">{task.end_time}</time>
              {task.reminder != null && <small>{task.reminder === 0
                ? t("Reminder at deadline", "تذكير عند الموعد")
                : t(`Reminder ${task.reminder} min before`, `تذكير قبل الموعد بـ ${number.format(task.reminder)} دقيقة`)}</small>}
            </span>
            {task.notes && <small className="routine-choice-notes" dir="auto" title={task.notes}>{task.notes}</small>}
            {includedIds.has(task.id) && <small>{t("Already in this routine", "مضافة إلى هذا الروتين")}</small>}
            </span>
          </label>
        </li>)}
      </ul>}
      {loading && <p className="field-hint" role="status">{t("Loading tasks…", "جارٍ تحميل المهام…")}</p>}
      {!loading && (current?.failed
        ? <p className="form-error" role="alert">{t("Could not load tasks. Check your connection and try again.", "تعذّر تحميل المهام. تحقّق من اتصالك وحاول مجددًا.")}</p>
        : !tasks.length && <p className="field-hint" role="status">{query
          ? t("No tasks match your search.", "لا توجد مهام تطابق بحثك.")
          : t("Your saved tasks will appear here.", "ستظهر مهامك المحفوظة هنا.")}</p>)}
      {showAction && <button className="button secondary routine-choice-page" type="button" aria-disabled={!canContinue} onClick={() => {
        if (!canContinue) return;
        if (current?.failed) setAttempt(value => value + 1);
        else if (current?.next) setBefore(current.next);
      }}>
        {current?.failed ? t("Try again", "المحاولة مجددًا") : current?.next ? t("Load more tasks", "تحميل المزيد من المهام")
          : t("All tasks loaded", "تم تحميل كل المهام")}
      </button>}
    </div>
  </Dialog>;
}
