const knownProviders = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
]);

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 2048 || !/^https:\/\/[a-z0-9.-]+(?::443)?\//i.test(endpoint) || /[\s\\#]/.test(endpoint)) {
    return false;
  }

  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.pathname === "/") return false;
    const host = url.hostname;
    if (host === "fcm.googleapis.com") return /^\/(?:fcm\/send|wp)\/[^/]+/.test(url.pathname);
    if (host === "android.googleapis.com") return /^\/gcm\/send\/[^/]+/.test(url.pathname);
    return knownProviders.has(host) || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
  } catch {
    return false;
  }
}

export function validPushKeys(p256dh: unknown, auth: unknown): boolean {
  if (typeof p256dh !== "string" || typeof auth !== "string" ||
      !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return false;

  const publicKey = Buffer.from(p256dh, "base64url");
  return publicKey.length === 65 && publicKey[0] === 4 &&
    publicKey.toString("base64url") === p256dh && Buffer.from(auth, "base64url").toString("base64url") === auth;
}
