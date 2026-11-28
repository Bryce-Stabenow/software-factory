import { invoke, isTauri } from '@tauri-apps/api/core';
import type { NotificationAdapter, NotificationPermission } from './notification-controller';

// A boolean permission query only says whether permission is granted. Before an
// authorization result has been observed, false must not be presented as denial.
export function notificationPermission(value: unknown, authorizationKnown = false): NotificationPermission {
  if (value === true || value === 'granted') return 'granted';
  if (value === 'denied' || value === false && authorizationKnown) return 'denied';
  if (value === false || value === null || value === 'default' || value === 'prompt' || value === 'prompt-with-rationale') return 'prompt';
  return 'unavailable';
}

interface NativeNotificationApi {
  isNative(): boolean;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  readAuthorizationKnown(): boolean;
  writeAuthorizationKnown(): void;
}

const authorizationKey = 'kulumin.notification-authorization-known';

export function createNativeNotifications(api: NativeNotificationApi): NotificationAdapter {
  let authorizationKnown = false;
  function known() {
    try { authorizationKnown ||= api.readAuthorizationKnown(); } catch { /* Storage may be unavailable. */ }
    return authorizationKnown;
  }
  function remember(permission: NotificationPermission) {
    if (permission === 'granted' || permission === 'denied') {
      authorizationKnown = true;
      try { api.writeAuthorizationKnown(); } catch { /* Retain the result for this app session. */ }
    }
    return permission;
  }
  // Use the plugin's IPC directly so delivery completion/rejection is observable;
  // the public sendNotification helper returns void.
  return {
    async permission() {
      if (!api.isNative()) return 'unavailable';
      const value = await api.invoke('plugin:notification|is_permission_granted');
      return remember(notificationPermission(value, known()));
    },
    async requestPermission() {
      if (!api.isNative()) return 'unavailable';
      const value = await api.invoke('plugin:notification|request_permission');
      // Here false is the result of an actual request, rather than a query.
      return remember(notificationPermission(value, true));
    },
    async send(body) {
      if (!api.isNative()) throw new Error('Desktop notifications require the native app.');
      await api.invoke('plugin:notification|notify', { options: { title: 'Kulumin', body } });
    },
  };
}

export const nativeNotifications = createNativeNotifications({
  isNative: isTauri,
  invoke,
  readAuthorizationKnown: () => localStorage.getItem(authorizationKey) === 'true',
  writeAuthorizationKnown: () => localStorage.setItem(authorizationKey, 'true'),
});
