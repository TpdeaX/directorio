import { cloudSync } from '../services/CloudSync.ts';
import type {
  ArenaCatalogMeta,
  CompanionSummary,
  CustomDirectoryLink,
  DailyRoutePick,
  DailyRoutePlan,
  DailyRouteState,
  DailyRouteStep,
  DailyRouteStepId,
  DirectoryCategory,
  DirectoryConfig,
  EcoAppId,
  EcosystemScope,
  RouteLog,
  ThemeMode,
} from '../types.ts';
import { buildAgenda, type UmbralData } from './agenda.ts';
import { safeUrl } from '../services/safeUrl.ts';

import { mergeSharedRecents, readSharedRecents, type SharedRecentEntry } from '../services/SharedRecent.ts';

const STORAGE_KEY = 'atelier_directory_config_v1';
const THEME_KEY = 'umbral-theme';
const ARENA_META_KEY = 'omni_arena_catalog_meta_v1';
export const DAILY_ROUTE_STORAGE_KEY = 'dir_daily_route_done_v1';
export const DIRECTORY_STORAGE_KEY = STORAGE_KEY;
/** Con qué proyecto y espacio ya se juntó este equipo alguna vez. */
const SYNCED_KEY = 'dir_cloud_synced_v1';
const BACKUP_KEY = 'dir_config_backup_v1';
const DOCS_CACHE_KEY = 'dir_docs_count_v1';
const DEFAULT_NAME = 'Mi perfil';
const DEFAULT_INITIALS = 'MP';
const ROUTE_HISTORY_DAYS = 90;

const DEFAULT_ARENA_META: ArenaCatalogMeta = {
  version: 1,
  total: 53,
  academies: 22,
  dexterity2d: 13,
  action3d: 5,
  updatedAt: 0,
};

const ECO_APP_PORT: Record<EcoAppId, number> = {
  directorio: 5178,
  atelier: 5176,
  unumbral: 5177,
  arena: 5175,
};

const ECO_APP_PATH: Record<EcoAppId, string> = {
  directorio: '/directorio/',
  atelier: '/atelier-diario/',
  unumbral: '/UNUmbral/',
  arena: '/omni-arena/',
};

export const DEFAULT_DIRECTORY_ORDER = [
  'mod-compass',
  'mod-reader',
  'mod-studio',
  'mod-calligraphy',
  'mod-drawing',
  'mod-typing',
  'mod-language',
  'mod-mindset',
  'mod-focuslab',
  'mod-singing',
  'mod-calm',
  'mod-critical',
  'mod-writing',
  'mod-finance',
  'mod-vitality',
  'mod-career',
  'mod-guides',
  'app-unumbral',
  'app-neurolab',
  'app-arena',
];

function todayStamp(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeEcoTheme(raw: string | null | undefined): 'light' | 'dark' | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'dark' || v === 'night') return 'dark';
  if (v === 'light' || v === 'day') return 'light';
  return null;
}

function toInternalTheme(eco: 'light' | 'dark'): ThemeMode {
  return eco === 'dark' ? 'night' : 'day';
}

function toEcoTheme(theme: ThemeMode): 'light' | 'dark' {
  return theme === 'night' ? 'dark' : 'light';
}

function isPrivateIp(host: string): boolean {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

export function computeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return DEFAULT_INITIALS;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function defaultDirectoryConfig(): DirectoryConfig {
  return {
    userName: DEFAULT_NAME,
    userSubtitle: 'Sede Personal · Ecosistema',
    userInitials: DEFAULT_INITIALS,
    ecosystemTitle: 'Directorio del Ecosistema',
    ecosystemSubtitle: 'Portal Central · Atelier Diario, UNUmbral y OMNI ARENA',
    activeCategory: 'all',
    pinnedIds: ['app-unumbral', 'mod-studio', 'app-arena'],
    hiddenIds: [],
    order: [...DEFAULT_DIRECTORY_ORDER],
    customLinks: [],
    companionUrls: {
      atelier: '',
      unumbral: '',
      arena: '',
    },
    deletedLinkIds: [],
    routeLog: {},
    updatedAt: 0,
  };
}

const CATEGORIES: DirectoryCategory[] = ['all', 'atelier', 'universidad', 'entrenamiento', 'personal'];
const unique = (list: string[]) => [...new Set(list)];
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const text = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim()) || fallback;

/** Todo lo que llega de fuera (nube, .json) se vuelve a validar: enlaces, ids, categoría y color. */
function normalizeLinks(raw: unknown): CustomDirectoryLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: Partial<CustomDirectoryLink> | null): CustomDirectoryLink[] => {
    const url = safeUrl(c?.url);
    if (!c || !url || typeof c.id !== 'string' || !/^[\w-]+$/.test(c.id)) return [];
    const category = CATEGORIES.includes(c.category as DirectoryCategory) ? (c.category as DirectoryCategory) : 'all';
    return [
      {
        id: c.id,
        title: text(c.title, 'Acceso'),
        subtitle: text(c.subtitle, 'Acceso personalizado'),
        url,
        category: category === 'all' ? 'personal' : category,
        accent: /^#[0-9a-f]{6}$/i.test(c.accent ?? '') ? c.accent! : '#7b2cbf',
        iconKey: typeof c.iconKey === 'string' ? c.iconKey : 'link',
      },
    ];
  });
}

export function mergeRouteLogs(a: unknown, b: unknown): RouteLog {
  const out: RouteLog = {};
  for (const log of [a, b]) {
    if (!log || typeof log !== 'object') continue;
    for (const [day, steps] of Object.entries(log as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !steps || typeof steps !== 'object') continue;
      for (const id of VALID_ROUTE_STEP_IDS) {
        const at = Number((steps as Record<string, unknown>)[id]) || 0;
        if (at && Math.abs(at) > Math.abs(out[day]?.[id] ?? 0)) (out[day] ??= {})[id] = at;
      }
    }
  }
  return Object.fromEntries(Object.entries(out).sort().slice(-ROUTE_HISTORY_DAYS));
}

export function normalizeConfig(raw: Partial<DirectoryConfig> | null | undefined): DirectoryConfig {
  const base = defaultDirectoryConfig();
  if (!raw || typeof raw !== 'object') return base;
  const userName = text(raw.userName, base.userName);
  return {
    ...base,
    userName,
    userSubtitle: text(raw.userSubtitle, base.userSubtitle),
    userInitials: text(raw.userInitials, computeInitials(userName)).slice(0, 3).toUpperCase(),
    ecosystemTitle: text(raw.ecosystemTitle, base.ecosystemTitle),
    ecosystemSubtitle: text(raw.ecosystemSubtitle, base.ecosystemSubtitle),
    activeCategory: CATEGORIES.includes(raw.activeCategory!) ? raw.activeCategory! : 'all',
    pinnedIds: Array.isArray(raw.pinnedIds) ? strings(raw.pinnedIds) : base.pinnedIds,
    hiddenIds: strings(raw.hiddenIds),
    order: unique([...strings(raw.order), ...DEFAULT_DIRECTORY_ORDER]),
    customLinks: normalizeLinks(raw.customLinks),
    companionUrls: {
      atelier: safeUrl(raw.companionUrls?.atelier),
      unumbral: safeUrl(raw.companionUrls?.unumbral),
      arena: safeUrl(raw.companionUrls?.arena),
    },
    deletedLinkIds: strings(raw.deletedLinkIds).slice(-200),
    routeLog: mergeRouteLogs(raw.routeLog, null),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

/**
 * Gana el más reciente, pero los accesos y la Ruta se unen (los borrados quedan marcados).
 * `union` (primera vez que se juntan dos equipos) también une fijados y ocultos.
 */
export function mergeConfigs(local: DirectoryConfig, incoming: DirectoryConfig, union = false): DirectoryConfig {
  const [newer, older] = incoming.updatedAt > local.updatedAt ? [incoming, local] : [local, incoming];
  const deleted = unique([...local.deletedLinkIds, ...incoming.deletedLinkIds]).slice(-200);
  const links = new Map([...older.customLinks, ...newer.customLinks].map((c) => [c.id, c]));
  deleted.forEach((id) => links.delete(id));
  return {
    ...newer,
    pinnedIds: union ? unique([...newer.pinnedIds, ...older.pinnedIds]) : newer.pinnedIds,
    hiddenIds: union ? unique([...newer.hiddenIds, ...older.hiddenIds]) : newer.hiddenIds,
    order: unique([...newer.order, ...older.order]).filter((id) => !deleted.includes(id)),
    customLinks: [...links.values()],
    deletedLinkIds: deleted,
    routeLog: mergeRouteLogs(local.routeLog, incoming.routeLog),
  };
}

/** Un .json solo sirve si trae una configuración reconocible: importar otra cosa no debe vaciar nada. */
export function isDirectoryConfig(raw: unknown): raw is Partial<DirectoryConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const c = raw as Record<string, unknown>;
  return ['order', 'pinnedIds', 'customLinks'].some((key) => Array.isArray(c[key]));
}

/** Qué cambiaría al reemplazar `current` por `raw`, en frases para la confirmación. */
export function previewReplace(current: DirectoryConfig, raw: Partial<DirectoryConfig>): string[] {
  const next = normalizeConfig(raw);
  const titles = (list: CustomDirectoryLink[], other: CustomDirectoryLink[]) =>
    list.filter((c) => !other.some((o) => o.title === c.title && o.url === c.url)).map((c) => c.title);
  const gone = titles(current.customLinks, next.customLinks);
  const added = titles(next.customLinks, current.customLinks);
  const rejected = (Array.isArray(raw.customLinks) ? raw.customLinks.length : 0) - next.customLinks.length;
  return [
    `Nombre: ${current.userName} → ${next.userName}`,
    `Accesos propios: ${current.customLinks.length} → ${next.customLinks.length}`,
    gone.length ? `Se quitan: ${gone.join(', ')}` : '',
    added.length ? `Se agregan: ${added.join(', ')}` : '',
    `Fijados: ${current.pinnedIds.length} → ${next.pinnedIds.length}`,
    `Ocultos: ${current.hiddenIds.length} → ${next.hiddenIds.length}`,
    rejected > 0 ? `${rejected} ${rejected === 1 ? 'acceso descartado' : 'accesos descartados'} por dirección no permitida` : '',
  ].filter(Boolean);
}

/** Lo que el usuario ve y decidió: para saber si hace falta preguntar. */
function visibleShape(c: DirectoryConfig): string {
  return JSON.stringify([c.userName, c.userInitials, c.pinnedIds, c.hiddenIds, c.order, c.customLinks, c.companionUrls]);
}

function syncTarget(): string {
  const cfg = cloudSync.getConfig();
  return `${cfg.supabaseUrl}|${cfg.spaceCode}`;
}

class DirectoryStore {
  private config: DirectoryConfig;
  private listeners = new Set<() => void>();
  private pushTimer = 0;

  constructor() {
    this.config = this.load();
  }

  private load(): DirectoryConfig {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultDirectoryConfig();
      return normalizeConfig(JSON.parse(raw) as Partial<DirectoryConfig>);
    } catch {
      return defaultDirectoryConfig();
    }
  }

  private persist(): boolean {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
      return true;
    } catch {
      return false;
    }
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  private schedulePush(): void {
    if (!cloudSync.isConfigured() || !cloudSync.getConfig().autoSync) return;
    window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => void this.pushNow(), 900);
  }

  private save(syncCloud = true): void {
    // Lo que no se sube (p. ej. la categoría abierta) no debe ganarle a la nube por fecha.
    if (syncCloud) this.config.updatedAt = Date.now();
    this.persist();
    this.notify();
    if (syncCloud) this.schedulePush();
  }

  /** Otra pestaña cambió la configuración. */
  public reload(): void {
    this.config = this.load();
  }

  public hasSynced(): boolean {
    try {
      return localStorage.getItem(SYNCED_KEY) === syncTarget();
    } catch {
      return false;
    }
  }

  public markSynced(): void {
    try {
      localStorage.setItem(SYNCED_KEY, syncTarget());
    } catch {
      // Sin almacenamiento se volverá a preguntar.
    }
  }

  public clearSynced(): void {
    try {
      localStorage.removeItem(SYNCED_KEY);
    } catch {
      // Nada que borrar.
    }
  }

  /** Primera vez contra esta nube, con cambios propios distintos: hay que preguntar antes de pisar nada. */
  public needsCloudChoice(remote: Partial<DirectoryConfig> | null | undefined): boolean {
    if (!remote || this.hasSynced() || this.config.updatedAt === 0) return false;
    return visibleShape(normalizeConfig(remote)) !== visibleShape(this.config);
  }

  private backup(): boolean {
    try {
      localStorage.setItem(BACKUP_KEY, JSON.stringify(this.config));
      return true;
    } catch {
      return false;
    }
  }

  public getBackup(): DirectoryConfig | null {
    try {
      const raw = localStorage.getItem(BACKUP_KEY);
      return raw ? normalizeConfig(JSON.parse(raw) as Partial<DirectoryConfig>) : null;
    } catch {
      return null;
    }
  }

  /**
   * Sustituye la configuración (importar o deshacer). Guarda antes una copia; sin copia no toca nada.
   * Lo que desaparece queda marcado como borrado para que la nube no lo reviva.
   */
  public replaceConfig(raw: Partial<DirectoryConfig>): boolean {
    const next = normalizeConfig(raw);
    const gone = this.config.deletedLinkIds;
    // Un acceso recuperado estrena id: otro equipo aún recuerda el anterior como borrado.
    next.customLinks.forEach((link) => {
      if (!gone.includes(link.id)) return;
      const id = `${link.id}-r${Date.now().toString(36)}`;
      const rename = (x: string) => (x === link.id ? id : x);
      next.order = next.order.map(rename);
      next.pinnedIds = next.pinnedIds.map(rename);
      next.hiddenIds = next.hiddenIds.map(rename);
      link.id = id;
    });
    const kept = new Set(next.customLinks.map((c) => c.id));
    next.deletedLinkIds = unique([...gone, ...next.deletedLinkIds, ...this.config.customLinks.map((c) => c.id)])
      .filter((id) => !kept.has(id))
      .slice(-200);
    next.routeLog = mergeRouteLogs(this.config.routeLog, next.routeLog);
    next.updatedAt = Date.now();
    if (!this.backup()) return false;
    this.config = next;
    this.persist();
    this.notify();
    return true;
  }

  public markRoute(day: string, stepId: DailyRouteStepId, done: boolean): void {
    this.config.routeLog = mergeRouteLogs(this.config.routeLog, {
      [day]: { [stepId]: done ? Date.now() : -Date.now() },
    });
    // Sin tocar updatedAt: marcar un paso no debe ganarle a la nube el orden ni los accesos.
    this.persist();
    this.schedulePush();
  }

  public routeDay(day: string): Partial<Record<DailyRouteStepId, number>> {
    return { ...this.config.routeLog[day] };
  }

  public get(): DirectoryConfig {
    return {
      ...this.config,
      pinnedIds: [...this.config.pinnedIds],
      hiddenIds: [...this.config.hiddenIds],
      order: [...this.config.order],
      customLinks: this.config.customLinks.map((c) => ({ ...c })),
      companionUrls: { ...this.config.companionUrls },
      deletedLinkIds: [...this.config.deletedLinkIds],
      routeLog: structuredClone(this.config.routeLog),
    };
  }

  public getTheme(): ThemeMode {
    try {
      const normalized = normalizeEcoTheme(localStorage.getItem(THEME_KEY));
      if (normalized) return toInternalTheme(normalized);
    } catch {
      // Ignore storage error
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'night';
    }
    return 'day';
  }

  public setTheme(theme: ThemeMode): void {
    const eco = toEcoTheme(theme);
    try {
      localStorage.setItem(THEME_KEY, eco);
    } catch {
      // Ignore storage error
    }
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }

  public applyIncomingEcoTheme(): ThemeMode {
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        const param = normalizeEcoTheme(url.searchParams.get('eco_theme'));
        if (param) {
          localStorage.setItem(THEME_KEY, param);
          url.searchParams.delete('eco_theme');
          const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
          window.history.replaceState(null, '', cleanUrl || './');
        } else {
          const raw = localStorage.getItem(THEME_KEY);
          const norm = normalizeEcoTheme(raw);
          if (norm && raw !== norm) {
            localStorage.setItem(THEME_KEY, norm);
          }
        }
      } catch {
        // Ignore URL/storage errors
      }
    }
    const theme = this.getTheme();
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    return theme;
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  public applyRemote(
    remote: Partial<DirectoryConfig> | null | undefined,
    opts: { force?: boolean; rowUpdatedAt?: number; union?: boolean } = {}
  ): boolean {
    if (!remote) return false;
    const incoming = normalizeConfig(remote);
    incoming.updatedAt = Math.max(Number(opts.rowUpdatedAt) || 0, incoming.updatedAt);
    let next: DirectoryConfig;
    if (opts.force) {
      if (!this.backup()) return false;
      next = { ...incoming, routeLog: mergeRouteLogs(this.config.routeLog, incoming.routeLog) };
    } else {
      next = mergeConfigs(this.config, incoming, opts.union);
      // Lo unido es nuevo: con la fecha vieja, otro equipo se quedaría con la suya.
      if (opts.union) next.updatedAt = Date.now();
    }
    next.activeCategory = this.config.activeCategory;
    if (JSON.stringify(next) === JSON.stringify(this.config)) return false;
    this.config = next;
    this.persist();
    this.notify();
    return true;
  }

  public setCategory(cat: DirectoryCategory): void {
    this.config.activeCategory = cat;
    this.save(false);
  }

  public updateIdentity(patch: {
    userName?: string;
    userSubtitle?: string;
    userInitials?: string;
    ecosystemTitle?: string;
    ecosystemSubtitle?: string;
    atelierUrl?: string;
    unumbralUrl?: string;
    arenaUrl?: string;
  }): void {
    if (patch.userName !== undefined) {
      this.config.userName = patch.userName.trim() || DEFAULT_NAME;
      if (!patch.userInitials?.trim()) {
        this.config.userInitials = computeInitials(this.config.userName);
      }
    }
    if (patch.userInitials !== undefined && patch.userInitials.trim()) {
      this.config.userInitials = patch.userInitials.trim().slice(0, 3).toUpperCase();
    }
    if (patch.userSubtitle !== undefined) {
      this.config.userSubtitle = patch.userSubtitle.trim() || 'Sede Personal · Ecosistema';
    }
    if (patch.ecosystemTitle !== undefined) {
      this.config.ecosystemTitle = patch.ecosystemTitle.trim() || 'Directorio del Ecosistema';
    }
    if (patch.ecosystemSubtitle !== undefined) {
      this.config.ecosystemSubtitle =
        patch.ecosystemSubtitle.trim() || 'Portal Central · Atelier Diario, UNUmbral y OMNI ARENA';
    }
    if (patch.atelierUrl !== undefined) {
      this.config.companionUrls.atelier = safeUrl(patch.atelierUrl);
    }
    if (patch.unumbralUrl !== undefined) {
      this.config.companionUrls.unumbral = safeUrl(patch.unumbralUrl);
    }
    if (patch.arenaUrl !== undefined) {
      this.config.companionUrls.arena = safeUrl(patch.arenaUrl);
    }
    this.save(true);
  }

  public togglePin(id: string): void {
    if (this.config.pinnedIds.includes(id)) {
      this.config.pinnedIds = this.config.pinnedIds.filter((x) => x !== id);
    } else {
      this.config.pinnedIds = [id, ...this.config.pinnedIds];
    }
    this.save(true);
  }

  public toggleHidden(id: string): void {
    if (this.config.hiddenIds.includes(id)) {
      this.config.hiddenIds = this.config.hiddenIds.filter((x) => x !== id);
    } else {
      this.config.hiddenIds = [...this.config.hiddenIds, id];
    }
    this.save(true);
  }

  public moveItem(id: string, direction: -1 | 1): void {
    const allIds = [...this.config.order];
    this.config.customLinks.forEach((c) => {
      if (!allIds.includes(c.id)) allIds.push(c.id);
    });
    const idx = allIds.indexOf(id);
    if (idx === -1) return;
    const nextIdx = idx + direction;
    if (nextIdx < 0 || nextIdx >= allIds.length) return;
    [allIds[idx], allIds[nextIdx]] = [allIds[nextIdx], allIds[idx]];
    this.config.order = allIds;
    this.save(true);
  }

  /** null = la dirección no es http(s) ni una ruta relativa. */
  public addCustomLink(input: Omit<CustomDirectoryLink, 'id'>): CustomDirectoryLink | null {
    const url = safeUrl(input.url);
    if (!url) return null;
    const id = `custom-${Date.now().toString(36)}`;
    const link: CustomDirectoryLink = {
      id,
      title: input.title.trim(),
      subtitle: input.subtitle.trim() || 'Acceso personalizado',
      url,
      category: input.category,
      accent: input.accent || '#0284c7',
      iconKey: input.iconKey || 'link',
    };
    this.config.customLinks = [link, ...this.config.customLinks];
    this.config.order = [id, ...this.config.order];
    this.save(true);
    return link;
  }

  public removeCustomLink(id: string): void {
    this.config.deletedLinkIds = unique([...this.config.deletedLinkIds, id]).slice(-200);
    this.config.customLinks = this.config.customLinks.filter((c) => c.id !== id);
    this.config.order = this.config.order.filter((x) => x !== id);
    this.config.pinnedIds = this.config.pinnedIds.filter((x) => x !== id);
    this.config.hiddenIds = this.config.hiddenIds.filter((x) => x !== id);
    this.save(true);
  }

  public resetLayout(): void {
    const base = defaultDirectoryConfig();
    this.config.pinnedIds = base.pinnedIds;
    this.config.hiddenIds = [];
    this.config.order = [...DEFAULT_DIRECTORY_ORDER, ...this.config.customLinks.map((c) => c.id)];
    this.save(true);
  }

  /** Descarga y fusiona antes de subir. No sube nada hasta que se resolvió la primera elección. */
  public async pushNow(replace = false): Promise<boolean> {
    if (!cloudSync.isConfigured() || !this.hasSynced()) return false;
    if (!replace) {
      const row = (await cloudSync.pullAllScopes()).directory_config;
      if (cloudSync.lastError) return false;
      if (row) this.applyRemote(row.payload as Partial<DirectoryConfig>, { rowUpdatedAt: row.updated_at });
    }
    // Una configuración de fábrica sube con fecha mínima para no ganarle a nadie.
    return cloudSync.pushScope('directory_config', this.config, this.config.updatedAt || 1);
  }
}

export const directoryStore = new DirectoryStore();

function appendEcoThemeParam(baseUrl: string, ecoTheme: 'light' | 'dark'): string {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}eco_theme=${ecoTheme}`;
}

export function resolveEcoUrl(
  app: EcoAppId,
  opts: { hash?: string; carryTheme?: boolean; alwaysTheme?: boolean } = {}
): string {
  const cleanHash = opts.hash ? `#${opts.hash.replace(/^#/, '')}` : '';
  const carryTheme = opts.carryTheme !== false;
  const ecoTheme = toEcoTheme(directoryStore.getTheme());

  const customUrls = directoryStore.get().companionUrls;
  const custom =
    app === 'atelier'
      ? customUrls.atelier?.trim()
      : app === 'unumbral'
        ? customUrls.unumbral?.trim()
        : app === 'arena'
          ? customUrls.arena?.trim()
          : '';

  if (custom) {
    let base = `${custom.replace(/#.*$/, '').replace(/\/?$/, '/')}`;
    try {
      if (typeof window !== 'undefined' && carryTheme) {
        const targetOrigin = new URL(base, window.location.href).origin;
        if (opts.alwaysTheme || targetOrigin !== window.location.origin) {
          base = appendEcoThemeParam(base, ecoTheme);
        }
      }
    } catch {
      // Ignore malformed custom URL
    }
    return `${base}${cleanHash}`;
  }

  const loc = typeof window !== 'undefined' ? window.location : null;
  const host = loc?.hostname ?? '';
  const port = loc?.port ?? '';
  const protocol = loc?.protocol || 'http:';
  const isCapacitor =
    typeof window !== 'undefined' && Boolean((window as { Capacitor?: unknown }).Capacitor);

  const route = ECO_APP_PATH[app];
  const appPort = ECO_APP_PORT[app];

  let base = '';
  let crossOrigin = false;

  if (isCapacitor || (host === 'localhost' && port === '')) {
    base = `https://tpdeax.github.io${route}`;
    crossOrigin = true;
  } else if (host.endsWith('github.io')) {
    base = `..${route}`;
    crossOrigin = false;
  } else if (
    port !== '' &&
    (host === 'localhost' || host === '127.0.0.1' || isPrivateIp(host))
  ) {
    base = `${protocol}//${host}:${appPort}/`;
    crossOrigin = String(appPort) !== String(port);
  } else {
    base = `https://tpdeax.github.io${route}`;
    crossOrigin = true;
  }

  if ((crossOrigin || opts.alwaysTheme) && carryTheme) {
    base = appendEcoThemeParam(base, ecoTheme);
  }
  return `${base}${cleanHash}`;
}

/**
 * Los recientes se guardan como ruta publicada (`/atelier-diario/#x`). Aquí se traducen a la
 * dirección que sirve en este equipo (puerto local, APK o GitHub Pages).
 */
export function localizeHref(href: string): { href: string; eco: boolean } {
  for (const [app, path] of Object.entries(ECO_APP_PATH) as [EcoAppId, string][]) {
    if (!href.startsWith(path)) continue;
    const rest = href.slice(path.length);
    const resolved =
      !rest || rest.startsWith('#')
        ? resolveEcoUrl(app, { hash: rest.slice(1) })
        : `${resolveEcoUrl(app, { carryTheme: false })}${rest}`;
    return { href: resolved, eco: true };
  }
  return { href, eco: false };
}

export function resolveEcosystemAppUrl(
  target: 'atelier' | 'unumbral' | 'arena',
  hash = ''
): string {
  return resolveEcoUrl(target, { hash });
}

export function readArenaCatalogMeta(): ArenaCatalogMeta {
  try {
    const raw = localStorage.getItem(ARENA_META_KEY);
    if (!raw) return DEFAULT_ARENA_META;
    const parsed = JSON.parse(raw) as Partial<ArenaCatalogMeta>;
    const total = Number(parsed.total);
    const academies = Number(parsed.academies);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(academies) && academies >= 0) {
      return {
        version: 1,
        total,
        academies,
        dexterity2d: Number(parsed.dexterity2d) || DEFAULT_ARENA_META.dexterity2d,
        action3d: Number(parsed.action3d) || DEFAULT_ARENA_META.action3d,
        updatedAt: Number(parsed.updatedAt) || 0,
      };
    }
  } catch {
    // Fallback to default metadata
  }
  return DEFAULT_ARENA_META;
}

export function ratingToRankGrade(rating: number): string {
  if (rating >= 900) return 'OMNI';
  if (rating >= 800) return 'SS';
  if (rating >= 700) return 'S';
  if (rating >= 580) return 'A';
  if (rating >= 460) return 'B';
  if (rating >= 340) return 'C';
  return 'D';
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function formatRelativeEs(ts: number): string {
  if (!ts || ts <= 0) return 'Reciente';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Hace un momento';
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `Hace ${diffH} h`;
  const diffD = Math.floor(diffH / 24);
  return diffD === 1 ? 'Ayer' : `Hace ${diffD} días`;
}

/** Datos que solo están en este navegador y se leen aparte (IndexedDB). */
export interface LocalData {
  docs?: number | null;
  umbral?: UmbralData | null;
  now?: Date;
}

function docsCount(local: number | null | undefined, remote: number | null | undefined): number {
  try {
    const count = local || remote || Number(localStorage.getItem(DOCS_CACHE_KEY)) || 0;
    if (local != null || remote != null) localStorage.setItem(DOCS_CACHE_KEY, String(count));
    return count;
  } catch {
    return local || remote || 0;
  }
}

export function buildCompanionSummary(
  remoteScopes?: Partial<Record<EcosystemScope, { payload: unknown; updated_at: number }>>,
  remoteDocsCount?: number | null,
  local: LocalData = {}
): CompanionSummary {
  const now = local.now ?? new Date();
  const summary: CompanionSummary = {
    atelierHasData: false,
    atelierTodayDone: 0,
    atelierTotalModules: 17,
    atelierTodayHabits: {},
    atelierStreak: 0,
    atelierResume: null,
    sharedRecent: [],
    pendingItems: [],
    recommendedItems: [],
    docsCount: docsCount(local.docs, remoteDocsCount),
    unumbralHasData: false,
    unumbralCourses: 0,
    unumbralPendingTasks: 0,
    unumbralTodayClasses: 0,
    unumbralCycles: 0,
    unumbralUpdatedAt: 0,
    unumbralActiveToday: false,
    agenda: [],
    arenaHasData: false,
    arenaRank: '--',
    arenaOverall: 300,
    arenaSessions: 0,
    arenaScore: 0,
    arenaNeuroScore: null,
    arenaNeuroDailyDone: false,
    arenaUpdatedAt: 0,
  };

  let atelierRecents: SharedRecentEntry[] = [];

  try {
    const today = todayStamp(now);
    const yesterday = todayStamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));

    // 1. Atelier Diario (remoto vs local atelier_diario_profile_v1 -> heredado atelier_profile_v2)
    interface AtelierProfileShape {
      dailyStreak?: number;
      streak?: number;
      lastActiveDay?: string;
      todayHabits?: Record<string, boolean>;
      dailyTasks?: Record<string, Record<string, boolean>>;
      modulePrefs?: {
        reader?: { lastArticleTitle?: string };
      };
      progress?: {
        activity?: {
          lastModule?: string | null;
          lastVisitedAt?: number;
          recent?: { moduleId: string; at: number; label: string; detail: string }[];
        };
        reader?: { scrollByTitle?: Record<string, number> };
        language?: { missedOrthoIds?: string[] };
        drawing?: { savedDrafts?: Record<string, unknown[]>; mastery?: Record<string, number> };
        calligraphy?: { savedStrokes?: Record<string, unknown[]>; mastery?: Record<string, number> };
        typing?: { keyErrors?: Record<string, number> };
        calm?: { groundDone?: boolean[] };
        vault?: { reviewedToday?: number; dailyGoal?: number; lastReviewDay?: string };
      };
      updatedAt?: number;
    }
    const remoteAtelier = remoteScopes?.atelier_profile?.payload as AtelierProfileShape | undefined;
    const remoteAtelierTs = Number(remoteScopes?.atelier_profile?.updated_at) || Number(remoteAtelier?.updatedAt) || 0;
    const localAtelier =
      safeJsonParse<AtelierProfileShape>(localStorage.getItem('atelier_diario_profile_v1')) ||
      safeJsonParse<AtelierProfileShape>(localStorage.getItem('atelier_profile_v2'));
    const localAtelierTs = Number(localAtelier?.updatedAt) || 0;

    const atelier =
      remoteAtelier && (!localAtelier || remoteAtelierTs >= localAtelierTs)
        ? remoteAtelier
        : localAtelier;

    if (atelier && typeof atelier === 'object') {
      summary.atelierHasData = true;
      // Una racha sin actividad ni hoy ni ayer ya se cortó.
      summary.atelierStreak =
        atelier.lastActiveDay === today || atelier.lastActiveDay === yesterday
          ? Number(atelier.dailyStreak ?? atelier.streak) || 0
          : 0;
      if (atelier.todayHabits && typeof atelier.todayHabits === 'object') {
        const keys = Object.keys(atelier.todayHabits);
        summary.atelierTotalModules = keys.length || 17;
        if (atelier.lastActiveDay === today) {
          summary.atelierTodayHabits = Object.fromEntries(
            Object.entries(atelier.todayHabits).map(([k, v]) => [k, Boolean(v)])
          );
          summary.atelierTodayDone = Object.values(summary.atelierTodayHabits).filter(Boolean).length;
        } else {
          summary.atelierTodayDone = 0;
        }
      } else if (atelier.dailyTasks) {
        const todayMap = atelier.dailyTasks[today] ?? {};
        summary.atelierTodayHabits = Object.fromEntries(
          Object.entries(todayMap).map(([k, v]) => [k, Boolean(v)])
        );
        summary.atelierTodayDone = Object.values(summary.atelierTodayHabits).filter(Boolean).length;
      }

      const pr = atelier.progress;
      const act = pr?.activity;
      if (act?.lastModule) {
        const first = Array.isArray(act.recent)
          ? act.recent.find((r) => r.moduleId === act.lastModule)
          : undefined;
        summary.atelierResume = {
          moduleId: act.lastModule,
          label: first?.label || `Atelier · ${act.lastModule}`,
          detail: first?.detail || 'Retoma exactamente donde lo dejaste.',
          timeLabel: formatRelativeEs(act.lastVisitedAt || first?.at || atelier.updatedAt || 0),
          href: resolveEcosystemAppUrl('atelier', act.lastModule),
        };
      } else if (atelier.modulePrefs?.reader?.lastArticleTitle) {
        summary.atelierResume = {
          moduleId: 'reader',
          label: `Lectura · ${atelier.modulePrefs.reader.lastArticleTitle}`,
          detail: 'Última lectura guardada en Atelier Diario.',
          timeLabel: formatRelativeEs(atelier.updatedAt || 0),
          href: resolveEcosystemAppUrl('atelier', 'reader'),
        };
      }

      if (Array.isArray(act?.recent)) {
        atelierRecents = act.recent.map((r) => ({
          app: 'atelier' as const,
          id: r.moduleId,
          title: (r.label || r.moduleId).split('·')[0].trim(),
          subtitle: r.detail || '',
          href: resolveEcosystemAppUrl('atelier', r.moduleId),
          updatedAt: r.at,
        }));
      }

      // Pendientes reales de Atelier
      const halfRead = Object.entries(pr?.reader?.scrollByTitle ?? {}).find(
        ([, pct]) => typeof pct === 'number' && pct > 0 && pct < 100
      );
      if (halfRead) {
        summary.pendingItems.push({
          title: `Retomar lectura: ${halfRead[0].slice(0, 38)}`,
          subtitle: `Te quedaste al ${halfRead[1]}%.`,
          badge: `${halfRead[1]}%`,
          href: resolveEcosystemAppUrl('atelier', 'reader'),
          cta: 'Seguir leyendo',
          priority: 'high',
        });
      }
      const missedOrtho = pr?.language?.missedOrthoIds?.length ?? 0;
      if (missedOrtho > 0) {
        summary.pendingItems.push({
          title: `Repasar ${missedOrtho} ${missedOrtho === 1 ? 'regla fallada' : 'reglas falladas'} de Ortografía`,
          subtitle: 'Cola de fallos lista en Ortografía y Léxico.',
          badge: `${missedOrtho} fallos`,
          href: resolveEcosystemAppUrl('atelier', 'language'),
          cta: 'Repasar ahora',
          priority: 'high',
        });
      }
      // Igual que Atelier: desde 70 % de dominio el borrador deja de estar pendiente.
      const drawDrafts = Object.keys(pr?.drawing?.savedDrafts ?? {}).filter(
        (key) => !key.startsWith('lesson:') || (pr?.drawing?.mastery?.[key.slice(7)] ?? 0) < 70
      ).length;
      if (drawDrafts > 0) {
        summary.pendingItems.push({
          title: `Borrador de Dibujo guardado (${drawDrafts})`,
          subtitle: 'Tus trazos siguen en el lienzo listos para continuar.',
          badge: 'Borrador',
          href: resolveEcosystemAppUrl('atelier', 'drawing'),
          cta: 'Abrir lienzo',
          priority: 'high',
        });
      }
      const calDrafts = Object.keys(pr?.calligraphy?.savedStrokes ?? {}).filter(
        (key) => (pr?.calligraphy?.mastery?.[key] ?? 0) < 70
      ).length;
      if (calDrafts > 0) {
        summary.pendingItems.push({
          title: 'Hoja de Caligrafía en curso',
          subtitle: 'Retoma tu trazo guardado y evalúa tu puntaje.',
          badge: 'En curso',
          href: resolveEcosystemAppUrl('atelier', 'calligraphy'),
          cta: 'Continuar',
        });
      }
      const groundDone = Array.isArray(pr?.calm?.groundDone)
        ? pr.calm.groundDone.filter(Boolean).length
        : 0;
      if (groundDone > 0 && groundDone < 15) {
        summary.pendingItems.push({
          title: `Calma 5-4-3-2-1 a medias (${groundDone}/15)`,
          subtitle: 'Completa el ejercicio sensorial en 2 minutos.',
          badge: `${groundDone}/15`,
          href: resolveEcosystemAppUrl('atelier', 'calm'),
          cta: 'Continuar calma',
        });
      }
    }

    // 2. UNUmbral (remoto unumbral_backup -> local unumbral_last_snapshot_v1 -> heredado atelier_umbral_snapshot_v1)
    interface UmbralRawBackup {
      data?: {
        cursos?: unknown[];
        tareas?: { estado?: string; completada?: boolean }[];
        ciclos?: unknown[];
        clases?: unknown[];
      };
      cursos?: unknown[];
      tareas?: { estado?: string; completada?: boolean }[];
      ciclos?: unknown[];
      clases?: unknown[];
      timestamp?: number;
      _updatedAt?: number;
      version?: number;
      updatedAt?: number;
      coursesCount?: number;
      pendingTasks?: number;
      todayClasses?: number;
      cyclesCount?: number;
    }

    const remoteUmbralWrap = remoteScopes?.unumbral_backup;
    const remoteUmbral = remoteUmbralWrap?.payload as UmbralRawBackup | undefined;
    const remoteUmbralTs =
      Number(remoteUmbralWrap?.updated_at) || Number(remoteUmbral?.timestamp) || 0;
    const localUmbralSnap = safeJsonParse<UmbralRawBackup>(
      localStorage.getItem('unumbral_last_snapshot_v1')
    );
    const localUmbralLegacy = safeJsonParse<UmbralRawBackup>(
      localStorage.getItem('atelier_umbral_snapshot_v1')
    );
    const localSnapTs = Number(localUmbralSnap?.updatedAt) || 0;

    const useRemoteUmbral = Boolean(remoteUmbral && (!localUmbralSnap || remoteUmbralTs >= localSnapTs));
    if (useRemoteUmbral && remoteUmbral) {
      const uData = remoteUmbral.data || remoteUmbral;
      summary.unumbralHasData = true;
      summary.unumbralCourses = Array.isArray(uData.cursos) ? uData.cursos.length : 0;
      const tareas = Array.isArray(uData.tareas) ? uData.tareas : [];
      summary.unumbralPendingTasks = tareas.filter(
        (t) => t.estado !== 'completed' && t.completada !== true
      ).length;
      summary.unumbralCycles = Array.isArray(uData.ciclos) ? uData.ciclos.length : 0;
      summary.unumbralUpdatedAt = remoteUmbralTs;
    } else if (localUmbralSnap && typeof localUmbralSnap.coursesCount === 'number') {
      summary.unumbralHasData = true;
      summary.unumbralCourses = Number(localUmbralSnap.coursesCount) || 0;
      summary.unumbralPendingTasks = Number(localUmbralSnap.pendingTasks) || 0;
      summary.unumbralTodayClasses = Number(localUmbralSnap.todayClasses) || 0;
      summary.unumbralCycles = Number(localUmbralSnap.cyclesCount) || 0;
      summary.unumbralUpdatedAt = localSnapTs;
    } else if (localUmbralSnap || localUmbralLegacy) {
      const uSource = localUmbralSnap?.data || localUmbralSnap || localUmbralLegacy;
      if (uSource) {
        summary.unumbralHasData = true;
        summary.unumbralCourses = Array.isArray(uSource.cursos) ? uSource.cursos.length : 0;
        const tareas = Array.isArray(uSource.tareas) ? uSource.tareas : [];
        summary.unumbralPendingTasks = tareas.filter(
          (t) => t.estado !== 'completed' && t.completada !== true
        ).length;
        summary.unumbralCycles = Array.isArray(uSource.ciclos) ? uSource.ciclos.length : 0;
        summary.unumbralUpdatedAt =
          Number(
            localUmbralSnap?._updatedAt ??
              localUmbralSnap?.timestamp ??
              localUmbralLegacy?._updatedAt ??
              localUmbralLegacy?.timestamp
          ) || 0;
      }
    }

    const detail = (useRemoteUmbral
      ? remoteUmbral!.data || remoteUmbral
      : local.umbral || localUmbralLegacy?.data || localUmbralLegacy) as UmbralData | null | undefined;
    // Sin resumen publicado, la base local de UNUmbral basta para contar.
    if (!summary.unumbralHasData && detail) {
      summary.unumbralHasData = true;
      summary.unumbralCourses = detail.cursos?.length ?? 0;
      summary.unumbralPendingTasks = (detail.tareas ?? []).filter(
        (t) => t.estado !== 'completed' && t.completada !== true
      ).length;
    }
    if (detail) {
      const agenda = buildAgenda(detail, now);
      summary.unumbralTodayClasses = agenda.todayClasses;
      summary.agenda = [agenda.nextClass, agenda.nextTask, agenda.freeNow].filter(Boolean);
    }
    summary.unumbralActiveToday = [localSnapTs, remoteUmbralTs].some((ts) => ts > 0 && todayStamp(new Date(ts)) === today);

    // 3. OMNI ARENA (remoto arena_profile vs local omni_arena_profile_v1)
    interface ArenaNeuroShape {
      neuroScore?: number;
      score?: number;
      pillars?: Record<string, number | { score?: number; value?: number }>;
      dailyPlan?: { day?: string; steps?: { completed?: boolean }[] };
    }
    interface ArenaProfileShape {
      level?: number;
      xp?: number;
      ratings?: Record<string, number>;
      bestScores?: Record<string, number>;
      playCounts?: Record<string, number>;
      neuroScore?: number;
      neuro?: ArenaNeuroShape;
      updatedAt?: number;
      // Legacy fallbacks
      rankTier?: string;
      totalSessions?: number;
      bestScore?: number;
      highScores?: Record<string, { bestScore?: number }>;
    }

    const remoteArenaWrap = remoteScopes?.arena_profile;
    const remoteArena = remoteArenaWrap?.payload as ArenaProfileShape | undefined;
    const remoteArenaTs =
      Number(remoteArenaWrap?.updated_at) || Number(remoteArena?.updatedAt) || 0;
    const localArena = safeJsonParse<ArenaProfileShape>(
      localStorage.getItem('omni_arena_profile_v1')
    );
    const localArenaTs = Number(localArena?.updatedAt) || 0;

    const arena =
      remoteArena && (!localArena || remoteArenaTs >= localArenaTs) ? remoteArena : localArena;

    if (arena && typeof arena === 'object') {
      summary.arenaHasData = true;
      const ratingValues = arena.ratings
        ? Object.values(arena.ratings).map(Number).filter((n) => Number.isFinite(n))
        : [];
      const overall =
        ratingValues.length > 0
          ? Math.round(ratingValues.reduce((a, b) => a + b, 0) / ratingValues.length)
          : 300;
      summary.arenaOverall = overall;
      summary.arenaRank = ratingValues.length > 0
        ? ratingToRankGrade(overall)
        : String(arena.rankTier || ratingToRankGrade(overall));

      const playCountValues = arena.playCounts
        ? Object.values(arena.playCounts).map((n) => Number(n) || 0)
        : [];
      summary.arenaSessions =
        playCountValues.length > 0
          ? playCountValues.reduce((a, b) => a + b, 0)
          : Number(arena.totalSessions) || 0;

      const bestValues = arena.bestScores
        ? Object.values(arena.bestScores).map((n) => Number(n) || 0)
        : arena.highScores
          ? Object.values(arena.highScores).map((h) => Number(h?.bestScore) || 0)
          : [];
      summary.arenaScore =
        bestValues.length > 0 ? Math.max(...bestValues) : Number(arena.bestScore) || 0;

      const directNeuro = Number(arena.neuroScore ?? arena.neuro?.neuroScore ?? arena.neuro?.score);
      if (Number.isFinite(directNeuro) && directNeuro > 0) {
        summary.arenaNeuroScore = Math.round(directNeuro);
      } else if (arena.neuro?.pillars && typeof arena.neuro.pillars === 'object') {
        const pillarNums = Object.values(arena.neuro.pillars)
          .map((v) =>
            typeof v === 'number'
              ? v
              : typeof v === 'object' && v !== null
                ? Number(v.score ?? v.value)
                : Number.NaN
          )
          .filter((n) => Number.isFinite(n) && n > 0);
        if (pillarNums.length > 0) {
          summary.arenaNeuroScore = Math.round(
            pillarNums.reduce((a, b) => a + b, 0) / pillarNums.length
          );
        }
      }

      const plan = arena.neuro?.dailyPlan;
      summary.arenaNeuroDailyDone = Boolean(
        plan?.day === today && Array.isArray(plan.steps) && plan.steps.length > 0 && plan.steps.every((s) => s?.completed)
      );

      summary.arenaUpdatedAt = Math.max(remoteArenaTs, localArenaTs);
    }

    // 4. Pendientes académicos + Recomendaciones inteligentes del ecosistema
    if (summary.unumbralPendingTasks > 0) {
      summary.pendingItems.unshift({
        title: `${summary.unumbralPendingTasks} ${summary.unumbralPendingTasks === 1 ? 'tarea pendiente' : 'tareas pendientes'} en UNUmbral`,
        subtitle: 'Revisa entregas próximas y planifica un bloque con plantilla Cornell.',
        badge: 'Universidad',
        href: resolveEcoUrl('unumbral'),
        cta: 'Abrir UNUmbral',
        priority: 'high',
      });
    }

    const hour = now.getHours();
    if (summary.unumbralPendingTasks > 0) {
      summary.recommendedItems.push({
        title: 'Organiza tu tarea urgente con plantilla Cornell',
        subtitle: 'Abre Cuaderno y PDF en modo Plantillas didácticas para avanzar en 15 min.',
        badge: 'Prioridad',
        href: resolveEcosystemAppUrl('atelier', 'studio'),
        cta: 'Ir a Cuaderno',
        priority: 'high',
      });
    }
    if (hour < 12) {
      summary.recommendedItems.push({
        title: 'Activa la mañana con Ortografía o Evocación Activa',
        subtitle: '5 minutos de práctica guiada suman racha y refuerzan memoria.',
        badge: 'Mañana',
        href: resolveEcosystemAppUrl('atelier', 'language'),
        cta: 'Practicar hoy',
      });
    } else if (hour < 19) {
      summary.recommendedItems.push({
        title: 'Avanza 1 lámina paso a paso en Dibujo o 5 min de Canto',
        subtitle: 'Entrena técnica guiada con guardado automático de trazos y puntaje.',
        badge: 'Tarde',
        href: resolveEcosystemAppUrl('atelier', 'drawing'),
        cta: 'Abrir taller',
      });
    } else {
      summary.recommendedItems.push({
        title: 'Cierra el día con Calma 3-6 y registro emocional',
        subtitle: 'Baja revoluciones y mide tu reducción de tensión antes de descansar.',
        badge: 'Noche',
        href: resolveEcosystemAppUrl('atelier', 'calm'),
        cta: 'Ir a Calma',
      });
    }
    const arenaMeta = readArenaCatalogMeta();
    summary.recommendedItems.push({
      title: 'Ronda rápida de entrenamiento en OMNI ARENA',
      subtitle: summary.arenaHasData
        ? `Rango actual ${summary.arenaRank} (${summary.arenaOverall} radar). Mantén tus reflejos e IQ activos.`
        : `${arenaMeta.total} disciplinas 2D/3D y ${arenaMeta.academies} academias guiadas para entrenar mente y música.`,
      badge: 'Arena',
      href: resolveEcoUrl('arena'),
      cta: 'Entrar a Arena',
    });

    summary.pendingItems = summary.pendingItems.slice(0, 4);
    summary.recommendedItems = summary.recommendedItems.slice(0, 3);
  } catch {
    // Ignore storage/parse errors
  }

  // Contrato compartido (local + nube) más la actividad que Atelier ya guardaba.
  summary.sharedRecent = mergeSharedRecents(
    mergeSharedRecents(readSharedRecents(), remoteScopes?.shared_recent?.payload),
    atelierRecents,
    6
  ).map((r) => ({
    app: r.app,
    title: r.title,
    subtitle: r.subtitle,
    timeLabel: formatRelativeEs(r.updatedAt),
    href: r.href,
  }));

  return summary;
}

const VALID_ROUTE_STEP_IDS: DailyRouteStepId[] = [
  'step-direction',
  'step-neuro',
  'step-body-skill',
];

function readRouteState(day: string): DailyRouteState | null {
  try {
    const parsed = safeJsonParse<DailyRouteState>(localStorage.getItem(DAILY_ROUTE_STORAGE_KEY));
    return parsed && parsed.day === day ? parsed : null;
  } catch {
    return null;
  }
}

function writeRouteState(state: DailyRouteState): void {
  try {
    localStorage.setItem(DAILY_ROUTE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage error
  }
}

export function readDailyRouteDone(day = todayStamp()): DailyRouteStepId[] {
  const log = directoryStore.routeDay(day);
  const local = readRouteState(day)?.doneIds;
  return VALID_ROUTE_STEP_IDS.filter((id) =>
    log[id] ? log[id]! > 0 : Array.isArray(local) && local.includes(id)
  );
}

export function toggleDailyRouteStep(
  stepId: DailyRouteStepId,
  day = todayStamp()
): DailyRouteStepId[] {
  const done = !readDailyRouteDone(day).includes(stepId);
  directoryStore.markRoute(day, stepId, done);
  const next = readDailyRouteDone(day);
  writeRouteState({ ...readRouteState(day), day, doneIds: next });
  return next;
}

/** Deja en el historial lo que las apps ya registraron, aunque no se marque a mano. */
export function recordRoute(plan: DailyRoutePlan): void {
  const log = directoryStore.routeDay(plan.day);
  plan.steps.forEach((step) => {
    if (step.auto && !((log[step.id] ?? 0) > 0)) directoryStore.markRoute(plan.day, step.id, true);
  });
}

function pickSteps(summary: CompanionSummary, hour: number): DailyRoutePick {
  const habits = summary.atelierTodayHabits ?? {};
  return {
    hour,
    direction: summary.unumbralPendingTasks > 0 && hour >= 10 && hour < 19 ? 'unumbral' : 'compass',
    skill:
      !habits.vitality && hour >= 9 && hour < 20
        ? 'vitality'
        : !(habits.read || habits.reader)
          ? 'reader'
          : !habits.mindset
            ? 'mindset'
            : 'guides',
  };
}

const SKILL_STEPS = {
  vitality: {
    title: 'Postura Pro y pausa corporal',
    subtitle: 'Activa el monitor webcam o 1 micro-pausa del mapa corporal en 4 min.',
    cta: 'Ir a Postura Pro',
    accent: '#0284c7',
    habits: ['vitality'],
  },
  reader: {
    title: 'Biblioteca y lectura rápida RSVP',
    subtitle: 'Lee un bloque breve con ritmo WPM y fija una idea clave.',
    cta: 'Abrir Biblioteca',
    accent: '#2563eb',
    habits: ['read', 'reader'],
  },
  mindset: {
    title: 'Criterio y Creatividad (SCAMPER)',
    subtitle: 'Activa pensamiento lateral o registra una frase con criterio propio.',
    cta: 'Ir a Creatividad',
    accent: '#ca8a04',
    habits: ['mindset'],
  },
  guides: {
    title: 'Rutas y YouTube · Micro-práctica',
    subtitle: 'Avanza 4 min en origami, dibujo o caligrafía con guía visual.',
    cta: 'Abrir Rutas',
    accent: '#dc2626',
    habits: ['guides', 'drawing', 'calligraphy'],
  },
};

export function buildDailyRoutePlan(
  summary: CompanionSummary,
  opts?: { hour?: number; day?: string; doneIds?: DailyRouteStepId[]; persist?: boolean }
): DailyRoutePlan {
  const day = opts?.day ?? todayStamp();
  const hour = opts?.hour ?? new Date().getHours();
  const doneIds = opts?.doneIds ?? readDailyRouteDone(day);
  const habits = summary.atelierTodayHabits ?? {};

  // Los 3 pasos se eligen una vez al día: completar uno lo marca, no lo cambia por otro.
  const stored = readRouteState(day);
  const pick = stored?.pick ?? pickSteps(summary, hour);
  if (!stored?.pick && opts?.persist !== false) writeRouteState({ day, doneIds: stored?.doneIds ?? [], pick });

  const periodLabel =
    hour < 12 ? 'Bloque de mañana' : hour < 19 ? 'Bloque de tarde' : 'Cierre de noche';

  const step = (base: Omit<DailyRouteStep, 'done' | 'auto'>, auto: boolean): DailyRouteStep => ({
    ...base,
    auto,
    done: auto || doneIds.includes(base.id),
  });

  // Paso 1 (3 min): Enfoque y Dirección
  const tasks = summary.unumbralPendingTasks;
  const step1 =
    pick.direction === 'unumbral'
      ? step(
          {
            id: 'step-direction',
            order: 1,
            minutes: 3,
            pillar: 'Enfoque y Dirección',
            title: 'Revisión rápida de tareas UNUmbral',
            subtitle: tasks
              ? `${tasks} ${tasks === 1 ? 'tarea pendiente' : 'tareas pendientes'} · elige la prioridad #1 del día.`
              : 'Sin tareas pendientes: revisa la semana.',
            href: resolveEcosystemAppUrl('unumbral'),
            cta: 'Abrir UNUmbral',
            accent: '#1d4ed8',
          },
          summary.unumbralActiveToday
        )
      : step(
          {
            id: 'step-direction',
            order: 1,
            minutes: 3,
            pillar: 'Enfoque y Dirección',
            title:
              pick.hour < 12
                ? 'Brújula Personal · Diario 3 min'
                : pick.hour < 19
                  ? 'Brújula Personal · Metas 90d'
                  : 'Brújula Personal · Cierre 3 min',
            subtitle:
              pick.hour < 12
                ? 'Define intención, revisa tus metas 90d y protege tus anti-hábitos.'
                : pick.hour < 19
                  ? 'Reajusta tu rumbo del bloque en 3 min sin saturarte.'
                  : 'Registra 1 logro del día y deja clara la intención de mañana.',
            href: resolveEcosystemAppUrl('atelier', 'compass'),
            cta: 'Abrir Brújula',
            accent: '#7c3aed',
          },
          Boolean(habits.compass)
        );

  // Paso 2 (8 min): Entrenamiento Cognitivo
  const step2 = step(
    {
      id: 'step-neuro',
      order: 2,
      minutes: 8,
      pillar: 'Entrenamiento Cognitivo',
      title: 'NeuroNation++ · Sesión Diaria',
      subtitle: summary.arenaNeuroDailyDone
        ? 'Sesión diaria completada hoy.'
        : summary.arenaNeuroScore !== null
          ? `NeuroScore ${summary.arenaNeuroScore} · sesión diaria guiada de memoria, lógica y velocidad.`
          : 'Test cognitivo base o sesión diaria de 8 min en NeuroNation++ Lab.',
      href: resolveEcosystemAppUrl('arena', 'neurolab'),
      cta: 'Abrir NeuroLab',
      accent: '#4f46e5',
    },
    summary.arenaNeuroDailyDone
  );

  // Paso 3 (4 min): Cuerpo o Habilidad
  const skill = SKILL_STEPS[pick.skill] ?? SKILL_STEPS.guides;
  const step3 = step(
    {
      id: 'step-body-skill',
      order: 3,
      minutes: 4,
      pillar: 'Cuerpo o Habilidad',
      title: skill.title,
      subtitle: skill.subtitle,
      href: resolveEcosystemAppUrl('atelier', pick.skill),
      cta: skill.cta,
      accent: skill.accent,
    },
    skill.habits.some((h) => habits[h])
  );

  const steps: DailyRouteStep[] = [step1, step2, step3];
  const completedCount = steps.filter((s) => s.done).length;
  const nextStep = steps.find((s) => !s.done) ?? null;

  return {
    day,
    periodLabel,
    totalMinutes: steps.reduce((acc, s) => acc + s.minutes, 0),
    completedCount,
    steps,
    nextStep,
  };
}
