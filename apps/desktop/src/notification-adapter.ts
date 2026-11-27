import { invoke, isTauri } from '@tauri-apps/api/core';
import type { NotificationAdapter, NotificationPermission } from './notification-controller';

// The notification plugin uses the Web Notification spelling `default` on desktop.
// Normalize it before exposing the permission state to the settings UI.
export function notificationPermission(value: unknown): NotificationPermission {
  if (value === true || value === 'granted') return 'granted';
  if (value === false || value === 'denied') return 'denied';
  if (value === null || value === 'default' || value === 'prompt' || value === 'prompt-with-rationale') return 'prompt';
  return 'unavailable';
}

// Use the plugin's IPC directly so delivery completion/rejection is observable;
// the public sendNotification helper returns void.
export const nativeNotifications: NotificationAdapter = {
  async permission() {
    if (!isTauri()) return 'unavailable';
    const granted = await invoke<unknown>('plugin:notification|is_permission_granted');
    return notificationPermission(granted);
  },
  async requestPermission() {
    if (!isTauri()) return 'unavailable';
    return notificationPermission(await invoke<unknown>('plugin:notification|request_permission'));
  },
  async send(body) {
    if (!isTauri()) throw new Error('Desktop notifications require the native app.');
    await invoke('plugin:notification|notify', { options: { title: 'Kulumin', body } });
  },
};
