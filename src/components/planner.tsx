"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, ListTodo, Pencil, Plus, RotateCcw, Star, Target, Timer } from "lucide-react";
import { addDays, addMonths, dueState, formatDate, formatTime, itemDate, startOfWeek, weekdays, type Goal, type Item, type Kind, type Workspace } from "@/lib/model";
import { useLanguage } from "@/components/language";
import { Empty, Progress } from "./primitives";
import { ReplanDialog, useDailyPriorities } from "./planning";
import { GoalMilestoneDetails, useGoalMilestones } from "./goal-milestones";

const arabicCategories = new Map([['Other', 'أخرى'], ['Course', 'دورة تعليمية'], ['Appointment', 'موعد'], ['Personal', 'شخصي'], ['Work', 'عمل'], ['Study', 'دراسة']]);

function chronological(a: Item, b: Item) {
  return Date.parse(a.starts_at ?? a.ends_at) - Date.parse(b.starts_at ?? b.ends_at);
}

type ItemActions = { onEdit: (item: Item) => void; onToggle: (item: Item) => void; onFocus?: (item: Item) => void; pending: Set<string> };
type PlannerActions = ItemActions & { onAdd: (kind: Kind, date?: string) => void; onSaveDay: (day: string, items: Item[]) => void };

export function ItemRow({ item, zone, now, onEdit, onToggle, onFocus, pending, priority = false }: {
  item: Item; zone: string; now: number; priority?: boolean;
} & ItemActions) {
  const { t, locale } = useLanguage();
  const task = item.kind === "task";
  const done = !!item.completed_at;
  const state = task && !done ? dueState(item.ends_at, now) : null;
  const when = task ? formatTime(item.ends_at, zone, locale)
    : t(`${formatTime(item.starts_at ?? item.ends_at, zone, locale)} to ${formatTime(item.ends_at, zone, locale)}`,
      `${formatTime(item.starts_at ?? item.ends_at, zone, locale)} إلى ${formatTime(item.ends_at, zone, locale)}`);
  const minutes = Math.ceil((Date.parse(item.ends_at) - now) / 60000);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const dueLabel = state ? t(state.label, state.type === "overdue" ? "متأخرة"
    : minutes < 60 ? `تستحق خلال ${number.format(minutes)} د`
      : `تستحق خلال ${number.format(Math.floor(minutes / 60))} س${minutes % 60 ? ` و${number.format(minutes % 60)} د` : ""}`) : "";
  const safeMeetingLink = item.location?.match(/^https?:\/\/[^\s]+$/i) ? item.location : null;
  return <li className={`item-row ${done ? "done" : ""}`}>
    {task ? <button type="button" className="complete-button" aria-label={t(`${done ? "Undo" : "Complete"} ${item.title}`, `${done ? "إلغاء إكمال" : "إكمال"} ${item.title}`)}
      disabled={pending.has(item.id)} onClick={() => onToggle(item)}>
      <span className="task-check"><Check size={16} aria-hidden="true" /></span>
    </button> : <span className="event-icon"><CalendarDays size={18} /></span>}
    <div className="item-copy">
      <strong dir="auto">{item.title}</strong>
      <span className="item-meta">
        <span><Clock3 size={14} aria-hidden="true" />{task ? t(`Due ${when}`, `الموعد النهائي: ${when}`) : when}</span>
        {priority && <span className="chip priority-chip"><Star size={12} aria-hidden="true" /> {t("Priority", "أولوية")}</span>}
        {!task && item.category && <span className="chip">{t(item.category, arabicCategories.get(item.category) ?? item.category)}</span>}
        {state && <span className={`chip ${state.type}`}>{dueLabel}</span>}
      </span>
      {item.notes && <small className="item-notes" dir="auto">{item.notes}</small>}
      {item.location && (safeMeetingLink
        ? <a href={safeMeetingLink} target="_blank" rel="noreferrer" className="item-notes text-link">{t("Open meeting link", "فتح رابط الاجتماع")}</a>
        : <small className="item-notes">{item.location}</small>)}
    </div>
    <div className="item-row-actions">
      {task && !done && onFocus && <button type="button" className="icon-button row-focus" aria-label={t(`Focus on ${item.title}`, `التركيز على ${item.title}`)} title={t("Focus on this task", "التركيز على هذه المهمة")} onClick={() => onFocus(item)}><Timer size={17} /></button>}
      <button className="icon-button row-edit" aria-label={t(`Edit ${item.title}`, `تعديل ${item.title}`)} onClick={() => onEdit(item)}><Pencil size={17} /></button>
    </div>
  </li>;
}

export function Home({ data, today, now, zone, onCalendar, onMove, resetAction, ...actions }: {
  data: Workspace; today: string; now: number; zone: string; onCalendar: () => void; onMove: (item: Item, day: string) => Promise<void>; resetAction?: ReactNode;
} & PlannerActions) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const [replanning, setReplanning] = useState(false);
  const priorities = useDailyPriorities(today, zone);
  const priorityIds = new Set(priorities.ids);
  const tasks = data.items.filter((item) => item.kind === "task" && itemDate(item, zone) === today)
    .sort((a, b) => Date.parse(a.ends_at) - Date.parse(b.ends_at));
  const done = tasks.filter((task) => task.completed_at).length;
  const lastOverdueDate = addDays(today, -14);
  const overdue = data.items.filter((item) => item.kind === "task" && !item.completed_at
    && itemDate(item, zone) >= lastOverdueDate && itemDate(item, zone) < today)
    .sort((a, b) => Date.parse(a.ends_at) - Date.parse(b.ends_at));
  const upcomingThrough = addDays(today, 30);
  const events = data.items.filter((item) => item.kind === "event" && Date.parse(item.ends_at) > now
    && itemDate(item, zone) <= upcomingThrough)
    .sort(chronological).slice(0, 5);

  return <div className="home-page">
    <section className="page-heading">
      <div><p className="date-caption">{formatDate(today, { weekday: "long", month: "long", day: "numeric" }, locale)}</p><h1>{t("Today", "اليوم")}</h1></div>
      <button className="button primary" onClick={() => actions.onAdd("task")}><Plus /> {t("Add task", "إضافة مهمة")}</button>
    </section>
    <section className="home-progress" aria-label={t("Daily progress", "التقدّم اليومي")}>
      <div><span>{t("Daily progress", "التقدّم اليومي")}</span><strong>{t(`${number.format(done)} of ${number.format(tasks.length)} complete`, `أُنجزت ${number.format(done)} من ${number.format(tasks.length)}`)}</strong></div>
      <Progress value={tasks.length ? (done / tasks.length) * 100 : 0} label={t("Daily task completion", "نسبة إنجاز مهام اليوم")} />
    </section>
    <div className="home-flow">
      <section className="panel home-tasks" aria-labelledby="today-tasks">
        <div className="panel-heading"><h2 id="today-tasks"><ListTodo /> {t("Today’s tasks", "مهام اليوم")}</h2><span className="count">{number.format(tasks.length)}</span></div>
        {tasks.length
          ? <ul className="item-list">{tasks.map((item) => <ItemRow key={item.id} item={item} zone={zone} now={now} priority={priorityIds.has(item.id)} {...actions} />)}</ul>
          : <Empty icon={ListTodo} title={t("Nothing on your list today", "لا توجد مهام في قائمتك اليوم")} detail={t("Use Add task above to plan your day.", "ابدأ يومك من زر إضافة مهمة في الأعلى.")} />}
      </section>
      {overdue.length > 0 && <details className="panel home-extra">
        <summary><span>{t("Overdue tasks", "المهام المتأخرة")}</span><span className="count">{number.format(overdue.length)}</span></summary>
        <ul className="item-list">{overdue.map((item) => <ItemRow key={item.id} item={item} zone={zone} now={now} {...actions} />)}</ul>
      </details>}
      {events.length > 0 && <details className="panel home-extra upcoming">
        <summary><span>{t("Upcoming events", "الأحداث القادمة")}</span><span className="count">{number.format(events.length)}</span></summary>
        <ul className="item-list">{events.map((item, index) => {
          const date = itemDate(item, zone);
          const previous = events[index - 1];
          return <li key={item.id} className="upcoming-group">
            {(!previous || itemDate(previous, zone) !== date) && <p className="group-date">{date === today ? t("Today", "اليوم") : formatDate(date, { weekday: "short", month: "short", day: "numeric" }, locale)}</p>}
            <ul><ItemRow item={item} zone={zone} now={now} {...actions} /></ul>
          </li>;
        })}</ul>
        <div className="panel-foot"><button className="button quiet" onClick={onCalendar}>{t("Open calendar", "فتح التقويم")} <ArrowRight size={17} /></button></div>
      </details>}
      <details className="panel home-tools">
        <summary>{t("Planning tools", "أدوات التخطيط")}</summary>
        <div className="planning-links">
          <button type="button" className="button secondary" onClick={() => { setReplanning(true); void priorities.refresh(); }}><Star aria-hidden="true" /> {t("Replan today", "إعادة تخطيط اليوم")}</button>
          <Link className="button quiet" href="/focus"><Timer aria-hidden="true" /> {t("Focus session", "جلسة تركيز")}</Link>
          <Link className="button quiet" href="/review"><CalendarDays aria-hidden="true" /> {t("Weekly review", "المراجعة الأسبوعية")}</Link>
          <Link className="button quiet" href="/routines"><ListTodo aria-hidden="true" /> {t("Routine templates", "قوالب الروتين")}</Link>
          {tasks.length > 0 && <button type="button" className="button quiet" onClick={() => actions.onSaveDay(today, tasks)}>{t("Save day as routine", "حفظ اليوم كروتين")}</button>}
          <Link className="button quiet" href="/habits"><Check aria-hidden="true" /> {t("Habit tracking", "متابعة العادات")}</Link>
          {resetAction}
        </div>
        <p className="home-points">{t(`${number.format(data.points)} total points`, `${number.format(data.points)} نقطة إجمالاً`)}</p>
      </details>
    </div>
    {replanning && <ReplanDialog today={today} allItems={data.items} todayTasks={tasks} overdue={overdue} priorities={priorities} zone={zone}
      onMove={onMove} onClose={() => setReplanning(false)} />}
  </div>;
}

export type CalendarView = "month" | "week" | "agenda";

export function Calendar({ items, anchor, today, zone, now, onDate, view, onView, resetAction, ...actions }: {
  items: Item[]; anchor: string; today: string; zone: string; now: number; onDate: (date: string) => void;
  view: CalendarView; onView: (view: CalendarView) => void; resetAction?: ReactNode;
} & PlannerActions) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const arabicWeekdays = ["الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد"];
  const month = anchor.slice(0, 7);
  const start = startOfWeek(view === "month" ? month + "-01" : anchor);
  const dayCount = view === "month" ? 42 : 7;
  const days = Array.from({ length: dayCount }, (_, i) => addDays(start, i));
  const itemsByDate = new Map<string, Item[]>();
  for (const item of [...items].sort(chronological)) {
    const key = itemDate(item, zone);
    const onDate = itemsByDate.get(key) ?? [];
    onDate.push(item);
    itemsByDate.set(key, onDate);
  }
  const agendaDates = [...itemsByDate.keys()].filter((date) => date >= anchor && date <= addDays(anchor, 30)).sort();
  const selected = itemsByDate.get(anchor) ?? [];
  const label = view === "month"
    ? formatDate(anchor, { month: "long", year: "numeric" }, locale)
    : view === "week"
      ? `${formatDate(start, { month: "short", day: "numeric" }, locale)} – ${formatDate(addDays(start, 6), { month: "short", day: "numeric", year: "numeric" }, locale)}`
      : formatDate(anchor, { month: "long", day: "numeric", year: "numeric" }, locale);

  function shift(unit: number) {
    onDate(view === "month" ? addMonths(anchor, unit) : addDays(anchor, unit * (view === "week" ? 7 : 30)));
  }

  return <>
    <div className="page-heading"><div><h1>{t("Calendar", "التقويم")}</h1><p>{t("See your tasks and events together.", "تابع مهامك وأحداثك في مكان واحد.")}</p></div>
      <div className="button-group">
        {resetAction}
        <button className="button secondary" onClick={() => actions.onAdd("task", anchor)}><Plus /> {t("Add task", "إضافة مهمة")}</button>
        <button className="button primary" onClick={() => actions.onAdd("event", anchor)}><Plus /> {t("Add event", "إضافة حدث")}</button>
      </div>
    </div>
    <section className="panel calendar-panel" aria-label={t("Calendar", "التقويم")}>
      <div className="calendar-tools">
        <div className="button-group">
          <button className="icon-button" aria-label={t("Previous period", "الفترة السابقة")} onClick={() => shift(-1)}><ChevronLeft /></button>
          <button className="icon-button" aria-label={t("Next period", "الفترة التالية")} onClick={() => shift(1)}><ChevronRight /></button>
          <h2>{label}</h2>
        </div>
        <div className="button-group">
          <button className="button secondary" onClick={() => onDate(today)}>{t("Today", "اليوم")}</button>
          <div className="segmented" aria-label={t("Calendar view", "طريقة عرض التقويم")}>
            {(["month", "week", "agenda"] as const).map((value) =>
              <button key={value} aria-pressed={value === view} onClick={() => onView(value)}>{t(value, { month: "شهر", week: "أسبوع", agenda: "جدول الأعمال" }[value])}</button>)}
          </div>
        </div>
      </div>
      {view !== "agenda" ? <>
        <div className="calendar-weekdays">{weekdays.map((day, index) => <span key={day}>{t(day, arabicWeekdays[index])}</span>)}</div>
        <div className={`calendar-grid ${view}`} key={view}>
          {days.map((date) => {
            const entries = itemsByDate.get(date) ?? [];
            return <button key={date} type="button" className={`calendar-day ${date === anchor ? "selected" : ""} ${date === today ? "today" : ""} ${date.slice(0, 7) !== month && view === "month" ? "outside" : ""}`}
              onClick={() => onDate(date)}
              aria-pressed={date === anchor} aria-current={date === today ? "date" : undefined}
              aria-label={t(`${formatDate(date, { weekday: "long", month: "long", day: "numeric" }, locale)}, ${number.format(entries.length)} items`, `${formatDate(date, { weekday: "long", month: "long", day: "numeric" }, locale)}، ${number.format(entries.length)} عنصر`)}>
              <span className="calendar-day-number">{number.format(Number(date.slice(-2)))}</span>
              {entries.slice(0, view === "week" ? 6 : 2).map((entry) =>
                <span key={entry.id} className={`calendar-entry ${entry.kind} ${entry.completed_at ? "finished" : ""}`}>
                  <span className="entry-dot" /><span dir="auto">{entry.title}</span>
                </span>)}
              {entries.length > (view === "week" ? 6 : 2) && <span className="calendar-more">{t(`+${number.format(entries.length - (view === "week" ? 6 : 2))} more`, `+${number.format(entries.length - (view === "week" ? 6 : 2))} أخرى`)}</span>}
            </button>;
          })}
        </div>
        <div className="calendar-legend"><span><i className="task" /> {t("Tasks", "المهام")}</span><span><i className="event" /> {t("Events", "الأحداث")}</span></div>
      </> : <div className="agenda">
        {agendaDates.length ? agendaDates.map((date) => <div key={date} className="agenda-day">
          <div className="day-routine-heading"><h3>{formatDate(date, { weekday: "long", month: "long", day: "numeric" }, locale)}</h3>
            {itemsByDate.get(date)?.some(item => item.kind === "task") && <button type="button" className="button quiet" onClick={() => actions.onSaveDay(date, itemsByDate.get(date) ?? [])}>{t("Save day as routine", "حفظ اليوم كروتين")}</button>}
          </div>
          <ul className="item-list">{itemsByDate.get(date)?.map((item) => <ItemRow key={item.id} item={item} zone={zone} now={now} {...actions} />)}</ul>
        </div>) : <Empty icon={CalendarDays} title={t("Nothing in the next 30 days", "لا شيء خلال الثلاثين يومًا القادمة")} detail={t("Add a task or event to start filling your calendar.", "أضف مهمة أو حدثًا لبدء تنظيم تقويمك.")} />}
      </div>}
    </section>
    {view !== "agenda" && <section className="panel" aria-label={t("Selected day", "اليوم المحدّد")}>
      <div className="panel-heading day-routine-heading"><h2>{formatDate(anchor, { weekday: "long", month: "long", day: "numeric" }, locale)}</h2>
        {selected.some(item => item.kind === "task") && <button type="button" className="button quiet" onClick={() => actions.onSaveDay(anchor, selected)}>{t("Save day as routine", "حفظ اليوم كروتين")}</button>}
      </div>
      {selected.length > 0
        ? <ul className="item-list">{selected.map((item) => <ItemRow key={item.id} item={item} zone={zone} now={now} {...actions} />)}</ul>
        : <p className="panel-message">{t("No tasks or events scheduled for this day.", "لا توجد مهام أو أحداث مجدولة لهذا اليوم.")}</p>}
    </section>}
  </>;
}

export function Goals({ goals, today, onAdd, onEdit, resetAction }: {
  goals: Goal[]; today: string; onAdd: () => void; onEdit: (goal: Goal) => void; resetAction?: ReactNode;
}) {
  const { t, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const milestones = useGoalMilestones(goals);
  return <>
    <div className="page-heading"><div><h1>{t("Goals", "الأهداف")}</h1><p>{t("Track your progress, one step at a time.", "تابع تقدّمك خطوة بخطوة.")}</p></div>
      <div className="button-group">{resetAction}<button className="button primary" onClick={onAdd}><Plus /> {t("Add goal", "إضافة هدف")}</button></div>
    </div>
    {goals.length
      ? <div className="goal-grid">{goals.map((goal) => {
        const achieved = goal.current >= goal.target;
        const percent = Math.round((goal.current / goal.target) * 100);
        return <article className="panel goal" key={goal.id}>
          <div className="goal-heading"><span className="empty-icon"><Target /></span>
            {achieved && <span className="chip achieved"><Check size={14} /> {t("Achieved", "تحقّق الهدف")}</span>}</div>
          <h2>{goal.title}</h2>
          <p className="goal-numbers"><strong>{number.format(goal.current)}</strong> / {number.format(goal.target)} {goal.unit}</p>
          <div className="goal-progress"><Progress value={percent} label={t(`${goal.title} progress`, `التقدّم في ${goal.title}`)} /><span>{t(`${number.format(percent)}%`, `${number.format(percent)}٪`)}</span></div>
          <div className="goal-footer">
            <span>{goal.target_date ? t(`Target date: ${formatDate(goal.target_date, { month: "short", day: "numeric", year: "numeric" }, locale)}`, `التاريخ المستهدف: ${formatDate(goal.target_date, { month: "short", day: "numeric", year: "numeric" }, locale)}`) : ""}</span>
            <button className="button quiet" onClick={() => onEdit(goal)} aria-label={t(`Update progress for ${goal.title}`, `تحديث التقدّم في ${goal.title}`)}>{t("Update progress", "تحديث التقدّم")}</button>
          </div>
          {milestones.isPro && goal.target_date && (milestones.anchors?.get(goal.id)
            ? <GoalMilestoneDetails goal={goal} anchor={milestones.anchors.get(goal.id)!} today={today} />
            : !milestones.error && <p className="goal-milestone-copy" role="status">{t("Loading weekly checkpoints…", "جارٍ تحميل المراحل الأسبوعية…")}</p>)}
        </article>;
      })}</div>
      : <div className="panel"><Empty icon={Target} title={t("What are you working toward?", "ما الذي تسعى لتحقيقه؟")} detail={t("Set a target in hours, pages, workouts, or any unit you choose.", "حدّد هدفًا بالساعات أو الصفحات أو التمارين أو أي وحدة تختارها.")}
        action={<button className="button secondary" onClick={onAdd}><Plus /> {t("Add your first goal", "إضافة هدفك الأول")}</button>} /></div>}
    {milestones.isPro && milestones.error && <div className="panel goal-milestone-error" role="alert"><p>{t("Could not load weekly checkpoints.", "تعذّر تحميل المراحل الأسبوعية.")}</p><button type="button" className="button quiet" onClick={milestones.retry}>{t("Try again", "حاول مجددًا")}</button></div>}
  </>;
}

export function Retry({ onClick }: { onClick: () => void }) {
  const { t } = useLanguage();
  return <button className="button secondary" onClick={onClick}><RotateCcw size={16} /> {t("Try again", "المحاولة مجددًا")}</button>;
}
