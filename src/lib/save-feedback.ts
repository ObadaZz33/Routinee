export type SaveSnapshot = Readonly<{ state: "idle" | "saving" | "saved" | "error" }>;

// Only operation names are retained in memory. Never keep payloads or retry writes
// automatically: a lost response can still mean the write reached the server.
export function createSaveFeedback() {
  const listeners = new Set<() => void>();
  let generation = 0;
  let active = 0;
  let saved = false;
  const failed = new Set<string>();
  let snapshot: SaveSnapshot = { state: "idle" };
  function publish() {
    snapshot = { state: active ? "saving" : failed.size ? "error" : saved ? "saved" : "idle" };
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset() { generation++; active = 0; saved = false; failed.clear(); publish(); },
    dismiss() { failed.clear(); saved = false; publish(); },
    async track<T>(key: string, action: () => Promise<T>): Promise<T> {
      const current = generation;
      active++; publish();
      try {
        const value = await action();
        if (current === generation) { saved = true; failed.delete(key); }
        return value;
      } catch (error) {
        if (current === generation) failed.add(key);
        throw error;
      } finally {
        if (current === generation) { active--; publish(); }
      }
    },
  };
}

export const saveFeedback = createSaveFeedback();
export const trackSave = saveFeedback.track;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  return value;
}

export async function rpcSaveKey(name: string, args: Record<string, unknown>) {
  const id = args.p_id ?? args.p_board ?? args.p_request ?? args.p_day;
  if (id) return `${name}:${id}`;
  // New drafts have no server ID. Hash their stable representation so an
  // unrelated successful creation cannot hide an earlier unconfirmed write.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(args))));
  return `${name}:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const savingRpc = new Set([
  "save_settings", "save_goal", "save_item", "delete_item", "complete_task", "move_task",
  "set_daily_priority", "board_create", "board_leave", "board_delete", "invite_join",
  "pro_generate_codes", "pro_revoke_code", "pro_redeem", "reminder_snooze",
  "focus_start", "focus_pause", "focus_resume", "focus_finish", "focus_stop", "focus_cancel",
  "routine_template_save", "routine_template_archive", "routine_template_apply",
  "habit_save", "habit_log", "habit_archive",
  "reset_section",
]);
