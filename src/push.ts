import { getServerUrl } from './api.js';

const KEY_PREFIX = 'xsplit.push.';

function storageKey(groupId: string): string {
  return `${KEY_PREFIX}${groupId}`;
}

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isPushEnabledFor(groupId: string): boolean {
  try {
    return Boolean(localStorage.getItem(storageKey(groupId)));
  } catch {
    return false;
  }
}

function serverBase(): string {
  return getServerUrl() ?? window.location.origin;
}

async function fetchPublicKey(): Promise<string | null> {
  const res = await fetch(`${serverBase()}/api/push/pubkey`);
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as { publicKey?: string | null };
  return data.publicKey ?? null;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js');
}

/**
 * Enables web-push notifications for a group on this device.
 * Throws user-friendly Italian errors (permission denied, server not configured…).
 */
export async function subscribeToGroupPush(groupId: string, memberId: string): Promise<void> {
  if (!pushSupported()) {
    throw new Error('Le notifiche push non sono supportate da questo browser.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Permesso notifiche negato. Abilitalo nelle impostazioni del browser per questo sito.');
  }
  const publicKey = await fetchPublicKey().catch(() => null);
  if (!publicKey) {
    throw new Error('Il server XSplit non ha le notifiche push configurate (chiavi VAPID mancanti).');
  }
  const registration = await ensureServiceWorker();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
  });
  const res = await fetch(`${serverBase()}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupId, memberId, subscription: subscription.toJSON() }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || 'Impossibile attivare le notifiche sul server.');
  }
  try {
    localStorage.setItem(storageKey(groupId), subscription.endpoint);
  } catch {
    /* ignore */
  }
}

export async function unsubscribeFromGroupPush(groupId: string): Promise<void> {
  const endpoint = (() => {
    try {
      return localStorage.getItem(storageKey(groupId));
    } catch {
      return null;
    }
  })();
  if (endpoint) {
    await fetch(`${serverBase()}/api/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, groupId }),
    }).catch(() => undefined);
  }
  try {
    localStorage.removeItem(storageKey(groupId));
  } catch {
    /* ignore */
  }
  if (pushSupported()) {
    const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
    const subscription = await registration?.pushManager.getSubscription().catch(() => null);
    await subscription?.unsubscribe().catch(() => false);
  }
}
