/** @typedef {{id:string,date:string,kind:'task'|'event',completed:boolean}} PlannedEntry */
/** @typedef {{day:string,tasks:number,events:number}} DaySuggestion */
/** @typedef {{completed:unknown[],goals:unknown[],postponed:{id:string,title:string,count:number}[]}} ReviewData */
/** @typedef {{task_title:string|null,focused_seconds:number}} FocusTotal */
/** @typedef {{history:{day:string,scheduled:boolean,complete:boolean}[]}} HabitHistory */

/** @param {string} day @param {number} count */
function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** Pick a deadline day from the next seven days using only saved item counts.
 * This cannot infer free hours because a task deadline has no duration.
 * @param {string} today @param {PlannedEntry[]} entries @param {string} [excludedId]
 * @returns {DaySuggestion}
 */
export function suggestRescheduleDay(today, entries, excludedId) {
  /** @type {DaySuggestion|null} */
  let best = null;
  let bestScore = Infinity;
  for (let offset = 1; offset <= 7; offset++) {
    const day = addDays(today, offset);
    const current = { day, tasks: 0, events: 0 };
    for (const entry of entries) {
      if (entry.id === excludedId || entry.date !== day) continue;
      if (entry.kind === 'event') current.events++;
      else if (!entry.completed) current.tasks++;
    }
    const score = current.tasks * 2 + current.events * 3;
    if (score < bestScore) { best = current; bestScore = score; }
  }
  return /** @type {DaySuggestion} */ (best);
}

/** @param {ReviewData} report @param {FocusTotal[]} focusTotals @param {HabitHistory[]} habits
 * @param {string} week @param {string} today
 */
export function summarizeWeeklyInsights(report, focusTotals, habits, week, today) {
  const last = addDays(week, 6);
  let habitCompleted = 0;
  let habitScheduled = 0;
  for (const habit of habits) for (const day of habit.history) {
    if (day.day < week || day.day > last || day.day > today || !day.scheduled) continue;
    habitScheduled++;
    if (day.complete) habitCompleted++;
  }
  const focusMinutes = Math.floor(focusTotals.reduce((sum, entry) => sum + Math.max(0, Number(entry.focused_seconds) || 0), 0) / 60);
  const leadingFocus = focusTotals.filter(entry => entry.task_title && entry.focused_seconds > 0)
    .sort((a, b) => b.focused_seconds - a.focused_seconds)[0];
  const postponed = report.postponed.reduce((sum, entry) => sum + Math.max(0, Number(entry.count) || 0), 0);
  const mostPostponed = [...report.postponed].sort((a, b) => b.count - a.count)[0];
  const completed = report.completed.length;
  const action = completed === 0 && focusMinutes === 0 && habitScheduled === 0 && postponed === 0 ? 'start'
    : mostPostponed?.count >= 2 ? 'postponed'
      : habitScheduled >= 3 && habitCompleted * 5 < habitScheduled * 3 ? 'habits'
        : focusMinutes < 60 ? 'focus' : 'continue';
  return { completed, focusMinutes, habitCompleted, habitScheduled, postponements: postponed,
    topFocusTask: leadingFocus?.task_title ?? null, action, actionTask: action === 'postponed' ? mostPostponed.title : null };
}
