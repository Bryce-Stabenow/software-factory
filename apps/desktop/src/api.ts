import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { Command, Response } from '../../../packages/contracts/src/index';

export interface CommandObserver {
  started(): unknown;
  connection(available: boolean): void;
  failed(command: Command, observation: unknown): void;
}
let observer: CommandObserver | null = null;
export function observeCommands(value: CommandObserver) {
  observer = value;
  return () => { if (observer === value) observer = null; };
}
function safely(action: () => void) { try { action(); } catch { /* Observers cannot affect workflow execution. */ } }

export async function command<T>(payload: Command): Promise<T> {
  const currentObserver = observer;
  let observation: unknown;
  safely(() => { observation = currentObserver?.started(); });
  let result: Response<T>;
  try {
  if (isTauri()) result = await invoke<Response<T>>('factory_command', { command: payload });
  else {
    const response = await fetch('/__factory', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Factory-Client': 'local-development' }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error(`Factory service unavailable (${response.status}). Start the development server with npm run dev.`);
    result = await response.json();
  }
  } catch (error) {
    safely(() => currentObserver?.connection(false));
    throw error;
  }
  safely(() => currentObserver?.connection(true));
  if (!result.ok) {
    safely(() => currentObserver?.failed(payload, observation));
    throw new Error(`${result.error.code}: ${result.error.message}`);
  }
  return result.data;
}

export const nativeDesktop = isTauri();
export async function restartService() {
  if (!nativeDesktop) throw new Error('Restart the development server from its terminal.');
  await invoke('factory_restart');
}

export async function selectRepositoryFolder(): Promise<string | null> {
  if (!nativeDesktop) throw new Error('Folder selection is available in the desktop app. Enter the repository path manually in the browser.');
  return await open({ title: 'Choose a Git repository', directory: true, multiple: false });
}
