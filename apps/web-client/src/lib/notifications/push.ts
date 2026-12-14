import type { KatsappApiClient } from "../api/client.js";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerServiceWorkerAndPush(
  apiClient: Pick<KatsappApiClient, "registerPushSubscription">,
  vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
): Promise<{ registered: boolean; pushSubscribed: boolean }> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return { registered: false, pushSubscribed: false };
  }

  const registration = await navigator.serviceWorker.register("/sw.js");
  if (!vapidPublicKey || !("PushManager" in window) || Notification.permission !== "granted") {
    return { registered: true, pushSubscribed: false };
  }

  let sub = await registration.pushManager.getSubscription();
  if (!sub) {
    sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
    });
  }

  const json = sub.toJSON();
  if (json.endpoint && json.keys?.p256dh && json.keys?.auth) {
    await apiClient.registerPushSubscription({
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
    });
    return { registered: true, pushSubscribed: true };
  }

  return { registered: true, pushSubscribed: false };
}
