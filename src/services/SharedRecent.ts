// Contrato compartido del ecosistema: localStorage (mismo origen) + Supabase scope 'shared_recent'.
import { portableUrl } from './safeUrl.ts';

export const SHARED_RECENT_KEY = 'omni_shared_recent_v1';

export interface SharedRecentEntry {
  app: 'atelier' | 'unumbral' | 'arena' | 'directorio';
  id: string;
  title: string;
  subtitle: string;
  href: string;
  updatedAt: number;
}

const APPS = ['atelier', 'unumbral', 'arena', 'directorio'];

function sanitize(raw: unknown): SharedRecentEntry[] {
  const list = Array.isArray(raw) ? raw : (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (e) =>
        e &&
        APPS.includes(e.app) &&
        typeof e.id === 'string' &&
        typeof e.title === 'string' &&
        // El dato puede venir de la nube: lista blanca de enlaces y nada de localhost.
        portableUrl(e.href) !== ''
    )
    .map((e) => ({
      app: e.app,
      id: e.id,
      title: e.title,
      subtitle: String(e.subtitle ?? ''),
      href: portableUrl(e.href),
      updatedAt: Number(e.updatedAt) || 0,
    }));
}

export function mergeSharedRecents(a: unknown, b: unknown, limit = 12): SharedRecentEntry[] {
  const byKey = new Map<string, SharedRecentEntry>();
  for (const entry of [...sanitize(a), ...sanitize(b)]) {
    const key = `${entry.app}:${entry.id}`;
    const prev = byKey.get(key);
    if (!prev || entry.updatedAt > prev.updatedAt) byKey.set(key, entry);
  }
  return [...byKey.values()].sort((x, y) => y.updatedAt - x.updatedAt).slice(0, limit);
}

export function readSharedRecents(): SharedRecentEntry[] {
  try {
    return mergeSharedRecents(JSON.parse(localStorage.getItem(SHARED_RECENT_KEY) || '[]'), []);
  } catch {
    return [];
  }
}

export function writeSharedRecents(list: SharedRecentEntry[]): void {
  try {
    localStorage.setItem(SHARED_RECENT_KEY, JSON.stringify(list));
  } catch {
    // Sin almacenamiento: no se persisten.
  }
}

export function recordSharedRecent(entry: SharedRecentEntry): SharedRecentEntry[] {
  const next = mergeSharedRecents([entry], readSharedRecents());
  writeSharedRecents(next);
  return next;
}
