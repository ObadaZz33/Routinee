/** @typedef {{current:number,target:number,target_date:string|null,milestone_started_on?:string,milestone_start_value?:number}} MilestoneGoal */
/** @typedef {{week:string,completed:unknown[],focusTotals:{focused_seconds:number}[]}} TrendWeek */
/** @typedef {{history:{day:string,scheduled:boolean,complete:boolean}[]}} TrendHabit */

/** @param {string} day @param {number} count */
function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** @param {string} from @param {string} to */
function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** @param {string} day */
function nextSunday(day) {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, weekday === 0 ? 7 : 7 - weekday);
}

/** Stable checkpoints use the goal's saved starting value and date.
 * @param {MilestoneGoal} goal @param {string} today
 */
export function buildGoalMilestones(goal, today) {
  const due = goal.target_date;
  const started = goal.milestone_started_on;
  const baseline = Number(goal.milestone_start_value);
  const current = Number(goal.current);
  const target = Number(goal.target);
  if (!due || !started || !Number.isFinite(baseline) || !Number.isFinite(current)
    || !Number.isFinite(target) || target <= 0) return null;

  const span = Math.max(1, daysBetween(started, due));
  const plannedGain = Math.max(0, target - baseline);
  const at = day => Math.min(target, baseline + plannedGain * Math.max(0, Math.min(1, daysBetween(started, day) / span)));
  const expectedToday = at(today);
  const daysLeft = Math.max(0, daysBetween(today, due));
  const neededPerWeek = current >= target || daysLeft === 0 ? 0 : (target - current) * 7 / daysLeft;
  const tolerance = Math.max(0.001, plannedGain * 0.05);
  const status = current >= target ? 'achieved'
    : today > due ? 'overdue'
      : current + tolerance < expectedToday ? 'behind' : 'on_track';
  /** @type {{day:string,target:number}[]} */
  const checkpoints = [];
  if (status !== 'achieved' && today <= due) {
    let day = nextSunday(today);
    while (day < due && checkpoints.length < 4) {
      checkpoints.push({ day, target: at(day) });
      day = addDays(day, 7);
    }
    checkpoints.push({ day: due, target });
  }
  return { status, expectedToday, neededPerWeek, checkpoints };
}

/** @param {TrendWeek[]} weeks @param {TrendHabit[]} habits @param {string} today */
export function summarizeFourWeekTrend(weeks, habits, today) {
  const rows = [...weeks].sort((a, b) => a.week.localeCompare(b.week)).map(entry => {
    const end = addDays(entry.week, 6);
    let habitCompleted = 0;
    let habitScheduled = 0;
    for (const habit of habits) for (const day of habit.history) {
      if (day.day < entry.week || day.day > end || day.day > today || !day.scheduled) continue;
      habitScheduled++;
      if (day.complete) habitCompleted++;
    }
    return {
      week: entry.week,
      completed: entry.completed.length,
      focusMinutes: Math.floor(entry.focusTotals.reduce((sum, item) => sum + Math.max(0, Number(item.focused_seconds) || 0), 0) / 60),
      habitCompleted, habitScheduled,
    };
  });
  return { weeks: rows, totals: rows.reduce((sum, row) => ({
    completed: sum.completed + row.completed,
    focusMinutes: sum.focusMinutes + row.focusMinutes,
    habitCompleted: sum.habitCompleted + row.habitCompleted,
    habitScheduled: sum.habitScheduled + row.habitScheduled,
  }), { completed: 0, focusMinutes: 0, habitCompleted: 0, habitScheduled: 0 }) };
}
