import type { ProviderHealth, ProviderUsage, ProviderUsageWindow } from '../../../packages/contracts/src/index';

export function usageNeedsRefresh(usage: ProviderUsage | undefined, now = Date.now()): boolean {
  const checked = usage ? Date.parse(usage.checkedAt) : NaN;
  return !Number.isFinite(checked) || now - checked > 60000;
}
export function remainingText(value: number | null): string {
  if (value === null) return 'Percentage unavailable';
  if (value > 0 && value < 0.1) return '<0.1% left';
  if (value < 100 && value > 99.9) return '>99.9% left';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value) + '% left';
}
export function windowLabel(window: ProviderUsageWindow): string {
  const minutes = window.durationMinutes;
  const position = window.id === 'primary' ? 'Primary window' : 'Secondary window';
  if (minutes === null) return position + ' · duration unknown';
  const [amount, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return position + ' · ' + new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount as number) + ' ' + unit + (amount === 1 ? '' : 's');
}
export function localUsageTime(value: string | null): string {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unknown';
}
export function resetText(value: string | null, now = Date.now()): string {
  if (!value) return 'Reset time unavailable';
  return (Date.parse(value) <= now ? 'Reported reset: ' : 'Resets: ') + localUsageTime(value);
}

export function usageIndicator(health: ProviderHealth | undefined, connected: boolean, loading: boolean, refreshError = '') {
  const unavailable = (description: string) => ({ remainingPercent: null, label: 'ChatGPT · Primary window · ' + description });
  if (!connected) return unavailable('Service disconnected');
  if (loading) return unavailable('Checking usage…');
  if (refreshError) return unavailable('Usage refresh failed');
  if (!health) return unavailable('Usage unavailable');
  if (!health.available) return unavailable('Provider unavailable');
  if (!health.authenticated || health.usage?.status === 'signed_out') return unavailable('Signed out');
  const usage = health.usage;
  if (usage?.status === 'error') return unavailable('Usage refresh failed');
  if (usage?.status === 'unsupported') return unavailable('Usage unsupported');
  const percent = usage?.accountPrimary?.remainingPercent;
  if (usage?.status !== 'ready' || typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) return unavailable('Usage unavailable');
  return { remainingPercent: percent, label: 'ChatGPT · Primary window · ' + remainingText(percent) };
}

// One scheduler per workspace, shared by both headers and Settings.
export function createUsageRefreshScheduler(options: {
  state: () => { connected: boolean; visible: boolean; usage?: ProviderUsage };
  refresh: () => Promise<void>;
  subscribe: (wake: () => void) => () => void;
  now?: () => number;
  interval?: (tick: () => void) => () => void;
}) {
  const now = options.now ?? Date.now;
  let active = false, pending = false, lastAttempt = -Infinity;
  let unsubscribe: (() => void) | undefined, clear: (() => void) | undefined;
  const attempted = () => { lastAttempt = now(); };
  async function check() {
    const state = options.state();
    if (!active || pending || !state.connected || !state.visible || now() - lastAttempt <= 60000 || !usageNeedsRefresh(state.usage, now())) return;
    pending = true; attempted();
    try { await options.refresh(); } catch { /* Refresh owns the visible error state. */ }
    finally { attempted(); pending = false; }
  }
  return {
    attempted, check,
    start() {
      if (active) return;
      active = true;
      unsubscribe = options.subscribe(() => { void check(); });
      clear = (options.interval ?? (tick => { const timer = setInterval(tick, 15000); return () => clearInterval(timer); }))(() => { void check(); });
      void check();
    },
    stop() { active = false; unsubscribe?.(); clear?.(); },
  };
}
