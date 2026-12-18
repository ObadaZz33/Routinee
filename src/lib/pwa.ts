export type PushStatus = {
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
  configured: boolean;
  supported: boolean;
};

type SubscriptionStatus = {
  subscribed: boolean;
  configured: boolean;
  applicationServerKey?: string;
};

let registrationPromise: Promise<ServiceWorkerRegistration | null> | undefined;
let changingSubscription = false;
let subscriptionVersion = 0;
let preparedPush: {
  token: string;
  registration: ServiceWorkerRegistration;
  key: Uint8Array<ArrayBuffer>;
  subscription: PushSubscription | null;
} | undefined;

function supportsServiceWorker() {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator;
}

function supportsPush() {
  return supportsServiceWorker() && "PushManager" in window && "Notification" in window;
}

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!supportsServiceWorker()) return Promise.resolve(null);
  registrationPromise ??= navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
    .catch(() => {
      registrationPromise = undefined;
      return null;
    });
  return registrationPromise;
}

async function activeRegistration() {
  const registration = await registerServiceWorker();
  if (!registration || registration.active) return registration;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 6500); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function decodeKey(base64: string): Uint8Array<ArrayBuffer> {
  const base64Alphabet = base64.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64Alphabet), char => char.charCodeAt(0));
}

async function api<T>(token: string, path: string, method = "GET", body?: unknown, endpoint?: string): Promise<T> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + token,
      ...(endpoint ? { "X-Routinee-Push-Endpoint": endpoint } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Could not contact the notification service.");
    throw Object.assign(error, { httpStatus: response.status });
  }
  return data as T;
}

const subscriptionPath = "/api/notifications/subscription";

export async function pushStatus(accessToken: string): Promise<PushStatus> {
  if (!supportsPush()) {
    return { permission: "unsupported", subscribed: false, configured: false, supported: false };
  }

  const version = subscriptionVersion;
  const registration = await activeRegistration();
  if (!registration) {
    return { permission: Notification.permission, subscribed: false, configured: false, supported: true };
  }
  let subscription = await registration.pushManager.getSubscription();
  const status = await api<SubscriptionStatus>(accessToken, subscriptionPath, "GET", undefined, subscription?.endpoint);

  if (!changingSubscription && version !== subscriptionVersion) return pushStatus(accessToken);
  if (!changingSubscription && status.configured && subscription && !status.subscribed) {
    // A provider-expired or unowned endpoint must not be silently reused.
    changingSubscription = true;
    try {
      await subscription.unsubscribe();
      subscription = null;
    } finally {
      changingSubscription = false;
      subscriptionVersion++;
    }
  }
  if (!changingSubscription) {
    preparedPush = status.configured && status.applicationServerKey
      ? { token: accessToken, registration, key: decodeKey(status.applicationServerKey), subscription }
      : undefined;
  }
  return {
    permission: Notification.permission,
    subscribed: Boolean(subscription && status.subscribed),
    configured: status.configured,
    supported: true,
  };
}

export async function enablePush(accessToken: string): Promise<PushStatus> {
  if (!supportsPush()) throw new Error("This browser cannot send push notifications.");
  if (Notification.permission === "denied") throw new Error("Allow Routinee notifications in your browser settings first.");
  const setup = preparedPush;
  if (!setup || setup.token !== accessToken) {
    await pushStatus(accessToken);
    throw new Error("Notification setup is ready. Tap Enable Notifications again.");
  }
  if (changingSubscription) throw new Error("Notification setup is already in progress.");

  // Safari needs subscribe itself to start inside the user's tap or click.
  changingSubscription = true;
  try {
    const subscription = setup.subscription ?? await setup.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: setup.key,
    });
    await api(accessToken, subscriptionPath, "POST", subscription.toJSON());
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      throw new Error("Notification permission was denied or dismissed. Check your browser settings and try again.");
    }
    throw error;
  } finally {
    changingSubscription = false;
    subscriptionVersion++;
  }
  return pushStatus(accessToken);
}

export async function disablePush(accessToken: string): Promise<void> {
  if (!supportsPush()) return;
  if (changingSubscription) throw new Error("Notification setup is already in progress.");

  changingSubscription = true;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const subscription = await registration?.pushManager.getSubscription();
    if (preparedPush?.token === accessToken) preparedPush = undefined;
    if (!subscription) return;

    try {
      await api(accessToken, subscriptionPath, "DELETE", { endpoint: subscription.endpoint });
    } finally {
      // Stop delivery to this browser even if it cannot reach the app server.
      await subscription.unsubscribe();
    }
  } finally {
    changingSubscription = false;
    subscriptionVersion++;
  }
}

export async function sendTestPush(accessToken: string): Promise<{ accepted: boolean; deliveryConfirmed: false }> {
  const registration = await activeRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) throw new Error("Enable notifications on this device first.");
  try {
    return await api(accessToken, "/api/notifications/test", "POST", { endpoint: subscription.endpoint });
  } catch (error) {
    if (error && typeof error === "object" && "httpStatus" in error && error.httpStatus === 410) {
      await subscription.unsubscribe();
      preparedPush = undefined;
    }
    throw error;
  }
}
