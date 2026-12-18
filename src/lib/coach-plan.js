/** @typedef {{title:string,date:string,end_time:string}} PlanTask */

export const maxPlanTasks = 6;

/** @param {unknown} value */
export function validPlanDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "0001-01-01"
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

/** @param {string} today */
export function latestPlanDate(today) {
  if (!validPlanDate(today)) return "";
  const date = new Date(`${today}T12:00:00Z`);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

/** Copy only fields the member may approve. Model data never grants permissions.
 * @param {unknown} value
 * @param {string} [today]
 * @returns {PlanTask|null}
 */
export function cleanPlanTask(value, today) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const task = /** @type {Record<string,unknown>} */ (value);
  if (typeof task.title !== "string" || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(task.title) || /<[^>]*>/.test(task.title)) return null;
  const title = task.title.trim().replace(/\s+/g, " ");
  if (!title || [...title].length > 140 || !validPlanDate(task.date) || typeof task.end_time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(task.end_time)) return null;
  const date = /** @type {string} */ (task.date);
  if (date < "1900-01-01") return null;
  if (today && date > latestPlanDate(today)) return null;
  return { title, date, end_time: task.end_time };
}

/** @param {unknown} value @param {string} [today] @returns {PlanTask[]} */
export function cleanPlanTasks(value, today) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxPlanTasks).map(task => cleanPlanTask(task, today)).filter(task => task !== null);
}

/** Structured output is optional. Never show an incomplete JSON envelope as chat.
 * @param {string} answer
 * @param {string} today
 * @returns {{reply:string,tasks:PlanTask[]}|null}
 */
export function readPlanAnswer(answer, today) {
  const trimmed = answer.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1] : trimmed;
  const structured = /^[{\[]/.test(candidate) || /```/.test(trimmed) || /"(?:reply|tasks)"\s*:/.test(trimmed);
  if (!structured) return { reply: trimmed, tasks: [] };
  try {
    const data = JSON.parse(candidate);
    if (!data || Array.isArray(data) || typeof data.reply !== "string" || !data.reply.trim() || data.reply.length > 20000) return null;
    return { reply: data.reply.trim(), tasks: cleanPlanTasks(data.tasks, today) };
  } catch { return null; }
}
