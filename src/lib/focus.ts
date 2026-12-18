export type FocusSession = {
  id: string;
  task_id: string | null;
  task_title: string | null;
  state: "running" | "paused";
  target_seconds: number;
  elapsed_seconds: number;
  remaining_seconds: number;
  deadline: string | null;
};

export type FocusStatus = {
  server_now: string;
  current: FocusSession | null;
  today_seconds: number;
  week_seconds: number;
  completed_today: number;
  break_until: string | null;
  recent: {
    id: string;
    task_title: string | null;
    focused_seconds: number;
    ended_at: string;
    state: "completed" | "stopped";
  }[];
};

export type FocusAnchor = { status: FocusStatus; receivedAt: number; serverNow: number };

export function anchorFocusStatus(status: FocusStatus, receivedAt = Date.now()): FocusAnchor {
  const parsed = Date.parse(status.server_now);
  return { status, receivedAt, serverNow: Number.isFinite(parsed) ? parsed : receivedAt };
}

// Recalculate from absolute time on each paint, including after a sleeping tab.
// All saved durations and totals come from the server, never this display clock.
export function focusRemainingSeconds(anchor: FocusAnchor, now = Date.now()) {
  const session = anchor.status.current;
  if (!session) return 0;
  const remaining = Math.max(0, session.remaining_seconds);
  if (session.state === "paused") return remaining;
  const serverNow = anchor.serverNow + Math.max(0, now - anchor.receivedAt);
  const deadline = session.deadline ? Date.parse(session.deadline) : NaN;
  return Math.max(0, Math.ceil(Number.isFinite(deadline)
    ? Math.min(remaining, (deadline - serverNow) / 1000)
    : remaining - Math.max(0, now - anchor.receivedAt) / 1000));
}

export function breakRemainingSeconds(anchor: FocusAnchor, now = Date.now()) {
  if (anchor.status.current || !anchor.status.break_until) return 0;
  const deadline = Date.parse(anchor.status.break_until);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, Math.ceil((deadline - anchor.serverNow - Math.max(0, now - anchor.receivedAt)) / 1000));
}

export function focusClockText(seconds: number, locale: string) {
  const value = Math.max(0, Math.ceil(seconds));
  const number = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
  return `${number.format(Math.floor(value / 60))}:${number.format(value % 60)}`;
}
