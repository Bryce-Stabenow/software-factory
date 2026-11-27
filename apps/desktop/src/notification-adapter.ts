import { invoke, isTauri } from '@tauri-apps/api/core';
import type { NotificationAdapter, NotificationPermission } from './notification-controller';

// Use the plugin's IPC directly so delivery completion/rejection is observable;
// the public sendNotification helper returns void.
export const nativeNotifications: NotificationAdapter = {
  async permission() {
    if (!isTauri()) return 'unavailable';
    const granted = await invoke<boolean | null>('plugin:notification|is_permission_granted');
    return granted === true ? 'granted' : granted === false ? 'denied' : 'prompt';
  },
  async requestPermission() {
    if (!isTauri()) return 'unavailable';
    return invoke<NotificationPermission>('plugin:notification|request_permission');
  },
  async send(body) {
    if (!isTauri()) throw new Error('Desktop notifications require the native app.');
    await invoke('plugin:notification|notify', { options: { title: 'Kulumin', body } });
  },
};
