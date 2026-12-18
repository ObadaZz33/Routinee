export type Kind = "task" | "event";
export type Repeat = "none" | "daily" | "weekly";
export type Scope = "one" | "series";

export type Settings = {
  display_name: string;
  timezone: string;
  sound: boolean;
  quiet_hours_enabled?: boolean;
  quiet_hours_start?: string;
  quiet_hours_end?: string;
};
export type Goal = { id: string; title: string; target: number; unit: string; current: number; target_date: string | null };
export type Item = {
  id: string;
  series_id: string;
  kind: Kind;
  title: string;
  date: string;
  starts_at: string | null;
  ends_at: string;
  timezone: string;
  start_time: string | null;
  end_time: string;
  notes: string | null;
  location: string | null;
  category: string | null;
  reminder: number | null;
  repeat: Repeat;
  weekdays: number[];
  repeat_until: string | null;
  completed_at: string | null;
  goal_id: string | null;
  goal_amount: number | null;
};
export type Board = { id: string; name: string; timezone: string; is_owner: boolean };
export type Score = { rank: number; display_name: string; score: number; is_me: boolean };
export type Alert = {
  id: string;
  title: string;
  kind: Kind | "test";
  body?: string;
  reminder_id?: string;
  due_at?: string;
  expires_at?: string;
};
export type Workspace = { settings: Settings | null; goals: Goal[]; items: Item[]; boards: Board[]; points: number };

export const emptyWorkspace: Workspace = { settings: null, goals: [], items: [], boards: [], points: 0 };
export const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function deviceZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function dateKey(date: Date | string, zone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(date));
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return [get("year"), get("month"), get("day")].join("-");
}

function utcDate(key: string) {
  return new Date(key + "T12:00:00Z");
}

export function addDays(key: string, count: number) {
  const date = utcDate(key);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function startOfWeek(key: string) {
  const day = utcDate(key).getUTCDay();
  return addDays(key, -((day + 6) % 7));
}

export function addMonths(key: string, count: number) {
  const date = utcDate(key.slice(0, 7) + "-01");
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 10);
}

export function formatDate(key: string, options: Intl.DateTimeFormatOptions, locale = "en") {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(utcDate(key));
}

export function formatTime(value: string, zone: string, locale = "en") {
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone, hour: "numeric", minute: "2-digit",
  }).format(new Date(value));
}

export function itemDate(item: Item, zone: string) {
  return dateKey(item.kind === "event" ? item.starts_at ?? item.ends_at : item.ends_at, zone);
}

export function dueState(end: string, now: number) {
  const minutes = Math.ceil((Date.parse(end) - now) / 60000);
  if (Date.parse(end) <= now) return { label: "Overdue", type: "overdue" };
  if (minutes > 120) return null;
  if (minutes < 60) return { label: `Due in ${minutes}m`, type: "soon" };
  const remainder = minutes % 60;
  return { label: `Due in ${Math.floor(minutes / 60)}h${remainder ? ` ${remainder}m` : ""}`, type: "soon" };
}

export const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function timeZones(current: string) {
  const common = Intl.supportedValuesOf?.("timeZone") ?? [];
  return [...new Set(["UTC", current, ...common])];
}
