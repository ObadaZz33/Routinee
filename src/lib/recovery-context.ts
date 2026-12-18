import type { Session } from "@supabase/supabase-js";

const key = "routinee-password-recovery-v1";

// This is a UI marker, not authorization. Supabase still verifies the session
// when saving the password. Never store recovery tokens in this marker.
export function rememberRecovery(session: Session | null) {
  try {
    if (session) window.sessionStorage.setItem(key, JSON.stringify({ userId: session.user.id, expiresAt: session.expires_at }));
    else window.sessionStorage.removeItem(key);
  } catch { /* Recovery still works in memory when browser storage is blocked. */ }
}

export function hasRecoveryContext(session: Session | null) {
  if (!session) return false;
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    return saved?.userId === session.user.id && saved?.expiresAt === session.expires_at && saved.expiresAt > Date.now() / 1000;
  } catch {
    return false;
  }
}
