const OFFLINE_CACHE = "routinee-offline-v3";
const OFFLINE_PAGE = "/offline.html";
const ICON = "/icons/icon-192.png";

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(OFFLINE_CACHE);
    await cache.addAll([OFFLINE_PAGE, ICON]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("routinee-offline-") && key !== OFFLINE_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.destination === "image" && url.pathname === ICON && !url.search) {
    event.respondWith(caches.match(ICON).then(icon => icon ?? fetch(event.request)));
    return;
  }
  if (event.request.mode !== "navigate") return;
  // Never add authenticated HTML, RSC, API responses, or invite URLs to caches.
  event.respondWith(fetch(event.request).catch(async () => {
    return await caches.match(OFFLINE_PAGE) ?? Response.error();
  }));
});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let payload = null;
    try {
      payload = event.data?.json();
    } catch {
      // A payload-free push can still display a generic reminder.
    }
    const kind = ["task", "event", "test"].includes(payload?.kind) ? payload.kind : "task";
    const id = typeof payload?.id === "string" ? payload.id : "routinee-reminder";
    const body = typeof payload?.body === "string" ? payload.body : "A reminder is ready.";

    // Safari requires foreground pushes to display a visible system notification.
    await self.registration.showNotification("Routinee", {
      body,
      icon: ICON,
      tag: "routinee-" + id,
      data: { kind, id, reminder_id: payload?.reminder_id },
    });

    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows.filter(client => client.visibilityState === "visible")) {
      client.postMessage({ type: "routinee-reminder", id, reminder_id: payload?.reminder_id, title: "Routinee", body, kind });
    }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const kind = event.notification.data?.kind;
  const route = kind === "event" ? "/calendar" : kind === "test" ? "/settings" : "/";
  event.waitUntil((async () => {
    const url = new URL(route, self.location.origin);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const routineeWindows = windows.filter(client => {
      const current = new URL(client.url);
      return current.origin === url.origin &&
        ["/", "/calendar", "/settings", "/goals", "/leaderboards"].includes(current.pathname);
    });
    const existing = routineeWindows.find(client => new URL(client.url).pathname === route)
      ?? routineeWindows.find(client => client.focused)
      ?? routineeWindows[0];
    if (existing) {
      if (new URL(existing.url).pathname === route) return existing.focus();
      const navigated = await existing.navigate(url.href).catch(() => null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(url.href);
  })());
});
