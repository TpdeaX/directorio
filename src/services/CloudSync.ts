import { accessToken } from './cloudSession.ts';
import type { EcosystemScope } from '../types.ts';

export interface CloudSyncConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  spaceCode: string;
  autoSync: boolean;
}

export interface RemoteScopeRow<T = unknown> {
  space_code: string;
  scope: EcosystemScope;
  payload: T;
  updated_at: number;
}

const CONFIG_KEY = 'atelier_cloud_sync_v1';
const TIMEOUT_MS = 6000;

export const OFFLINE_MESSAGE =
  'Modo local activo · No se pudo conectar con Supabase (tu proyecto puede estar pausado o sin conexión).';

export function classifyCloudError(err: unknown): {
  kind: 'paused_or_offline' | 'auth' | 'schema' | 'unknown';
  message: string;
} {
  const status = typeof err === 'number' ? err : 0;
  if (status === 401 || status === 403) {
    return { kind: 'auth', message: 'Supabase no dio permiso: inicia sesión (o revisa la Anon Key).' };
  }
  if (status === 400 || status === 404) {
    return { kind: 'schema', message: 'Falta ejecutar el SQL en Supabase (pestaña SQL de esta ventana).' };
  }
  if (!status || status >= 500) return { kind: 'paused_or_offline', message: OFFLINE_MESSAGE };
  return { kind: 'unknown', message: `Supabase respondió con un error (${status}). Tus datos siguen en este equipo.` };
}

export const SUPABASE_SETUP_SQL = `-- =====================================================================
-- Ecosistema OMNI (Directorio, Atelier Diario, UNUmbral, OMNI ARENA)
-- Acceso solo para tu usuario. Se puede ejecutar las veces que haga falta.
--
-- ANTES: Supabase -> Authentication -> Users -> Add user -> Create new user
--        (tu correo y una contraseña, con "Auto Confirm User" marcado)
--        e inicia sesión con él en tus apps.
-- DESPUÉS: pega todo esto en SQL Editor -> New query -> Run.
-- =====================================================================

-- 0. Sin exactamente un usuario no se toca nada.
do $$
declare total integer := (select count(*) from auth.users);
begin
  if total <> 1 then
    raise exception 'Debe haber exactamente un usuario (el tuyo) en Authentication -> Users. Ahora hay %.', total;
  end if;
end $$;

-- 1. Tabla de cuadernos digitales y anotaciones sobre PDFs
create table if not exists public.atelier_documents (
  space_code text not null,
  id text not null,
  title text not null,
  kind text not null default 'notebook',
  paper text not null default 'dotted',
  page_count integer not null default 1,
  pages jsonb not null default '{}'::jsonb,
  pdf_storage_path text,
  updated_at bigint not null,
  primary key (space_code, id)
);

-- 2. Tabla unificada de estado y configuraciones de todo el ecosistema
--    Scopes: 'directory_config' | 'atelier_profile' | 'unumbral_backup' | 'arena_profile'
create table if not exists public.ecosystem_state (
  space_code text not null,
  scope text not null,
  payload jsonb not null default '{}'::jsonb,
  updated_at bigint not null,
  primary key (space_code, scope)
);

-- 3. Habilitar sincronización en vivo (Realtime) de forma segura e idempotente
do $$
begin
  alter publication supabase_realtime add table public.atelier_documents;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.ecosystem_state;
exception when duplicate_object then null;
end $$;

-- 4. Seguridad: solo tu usuario puede leer y escribir
alter table public.atelier_documents enable row level security;
alter table public.ecosystem_state enable row level security;

-- Sin sesión no hay ni permiso de lectura: las apps avisan en vez de recibir listas vacías.
revoke all on public.atelier_documents, public.ecosystem_state from anon;
grant select, insert, update, delete on public.atelier_documents, public.ecosystem_state to authenticated;

-- 5. Bucket privado para los PDF sincronizados entre dispositivos
insert into storage.buckets (id, name, public)
values ('atelier-pdfs', 'atelier-pdfs', false)
on conflict (id) do update set public = false;

do $$
declare
  dueno uuid := (select id from auth.users);
  p record;
  t text;
begin
  -- Se quitan todas las reglas anteriores: se suman entre sí y una abierta dejaría la puerta abierta.
  for p in
    select schemaname, tablename, policyname from pg_policies
    where (schemaname = 'public' and tablename in ('atelier_documents', 'ecosystem_state'))
       or (schemaname = 'storage' and tablename = 'objects'
           and (policyname like 'atelier_pdfs%' or concat(qual, with_check) like '%atelier-pdfs%'))
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;

  foreach t in array array['atelier_documents', 'ecosystem_state'] loop
    execute format('create policy solo_dueno on public.%I for all to authenticated using (auth.uid() = %L) with check (auth.uid() = %L)', t, dueno, dueno);
  end loop;

  execute format('create policy atelier_pdfs_dueno on storage.objects for all to authenticated using (bucket_id = %L and auth.uid() = %L) with check (bucket_id = %L and auth.uid() = %L)',
    'atelier-pdfs', dueno, 'atelier-pdfs', dueno);
end $$;
`;

export function normalizeSupabaseUrl(input: string): string {
  const raw = input.trim().replace(/\/+$/, '');
  const dash = raw.match(/supabase\.com\/dashboard\/project\/([a-z0-9]{15,})/i);
  if (dash) return `https://${dash[1].toLowerCase()}.supabase.co`;
  if (/^[a-z0-9]{15,}$/i.test(raw)) return `https://${raw.toLowerCase()}.supabase.co`;
  const api = raw.match(/^(https:\/\/[a-z0-9-]+\.supabase\.co)/i);
  if (api) return api[1].toLowerCase();
  return raw;
}

class DirectorioCloudSync {
  private config: CloudSyncConfig;
  public lastSyncedAt = 0;
  public lastError = '';
  private listeners = new Set<() => void>();

  constructor() {
    this.config = this.loadConfig();
  }

  private loadConfig(): CloudSyncConfig {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CloudSyncConfig>;
        return {
          supabaseUrl: normalizeSupabaseUrl(parsed.supabaseUrl ?? ''),
          supabaseAnonKey: (parsed.supabaseAnonKey ?? '').trim(),
          spaceCode: (parsed.spaceCode || 'mi-espacio').trim().toLowerCase(),
          autoSync: parsed.autoSync ?? true,
        };
      }
    } catch {
      // Ignore storage error
    }
    return {
      supabaseUrl: '',
      supabaseAnonKey: '',
      spaceCode: 'mi-espacio',
      autoSync: true,
    };
  }

  public getConfig(): CloudSyncConfig {
    this.config = this.loadConfig();
    return { ...this.config };
  }

  public isConfigured(): boolean {
    const cfg = this.getConfig();
    return Boolean(
      cfg.supabaseUrl.startsWith('https://') &&
        cfg.supabaseAnonKey.length > 20 &&
        cfg.spaceCode.length >= 3
    );
  }

  public saveConfig(next: CloudSyncConfig): void {
    this.config = {
      supabaseUrl: normalizeSupabaseUrl(next.supabaseUrl),
      supabaseAnonKey: next.supabaseAnonKey.trim(),
      spaceCode: next.spaceCode.trim().toLowerCase() || 'mi-espacio',
      autoSync: next.autoSync,
    };
    this.lastError = '';
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config));
    } catch {
      // Ignore storage error
    }
    this.notify();
  }

  public exportConfigToken(): string {
    return JSON.stringify(this.getConfig());
  }

  public importConfigToken(raw: string): boolean {
    try {
      const parsed = JSON.parse(raw.trim()) as Partial<CloudSyncConfig>;
      if (!parsed.supabaseUrl || !parsed.supabaseAnonKey) return false;
      this.saveConfig({
        supabaseUrl: parsed.supabaseUrl,
        supabaseAnonKey: parsed.supabaseAnonKey,
        spaceCode: parsed.spaceCode || 'mi-espacio',
        autoSync: parsed.autoSync ?? true,
      });
      return true;
    } catch {
      return false;
    }
  }

  public onStatusChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  private fail(err: unknown): string {
    this.lastError = classifyCloudError(err).message;
    this.notify();
    return this.lastError;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    // Con sesión iniciada manda el token del usuario; sin ella, la clave pública como antes.
    const token = await accessToken(this.config);
    return fetch(url, {
      ...init,
      headers: {
        ...this.headers(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers as Record<string, string>),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      apikey: this.config.supabaseAnonKey,
      Authorization: `Bearer ${this.config.supabaseAnonKey}`,
    };
  }

  public async testConnection(): Promise<{ ok: boolean; message: string }> {
    if (!this.isConfigured()) {
      return { ok: false, message: 'Completa URL, Anon Key y código de espacio.' };
    }
    try {
      const url = `${this.config.supabaseUrl}/rest/v1/ecosystem_state?select=scope&limit=1`;
      const res = await this.request(url);
      if (!res.ok) return { ok: false, message: this.fail(res.status) };
      this.lastError = '';
      this.lastSyncedAt = Date.now();
      this.notify();
      return {
        ok: true,
        message: `Conexión verificada en el espacio «${this.config.spaceCode}».`,
      };
    } catch (err) {
      return { ok: false, message: this.fail(err) };
    }
  }

  public async pushScope<T>(scope: EcosystemScope, payload: T, updatedAt?: number): Promise<boolean> {
    if (!this.isConfigured()) return false;
    const ts = updatedAt || Date.now();
    try {
      const res = await this.request(
        `${this.config.supabaseUrl}/rest/v1/ecosystem_state?on_conflict=space_code,scope`,
        {
          method: 'POST',
          headers: {
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({
            space_code: this.config.spaceCode,
            scope,
            payload,
            updated_at: ts,
          }),
        }
      );
      if (!res.ok) {
        this.fail(res.status);
        return false;
      }
      this.lastSyncedAt = Date.now();
      this.lastError = '';
      this.notify();
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  public async pullAllScopes(): Promise<Partial<Record<EcosystemScope, RemoteScopeRow>>> {
    if (!this.isConfigured()) return {};
    try {
      const url = `${this.config.supabaseUrl}/rest/v1/ecosystem_state?space_code=eq.${encodeURIComponent(
        this.config.spaceCode
      )}&select=space_code,scope,payload,updated_at`;
      const res = await this.request(url);
      if (!res.ok) {
        this.fail(res.status);
        return {};
      }
      const rows = (await res.json()) as RemoteScopeRow[];
      const map: Partial<Record<EcosystemScope, RemoteScopeRow>> = {};
      rows.forEach((row) => {
        map[row.scope] = row;
      });
      this.lastSyncedAt = Date.now();
      this.lastError = '';
      this.notify();
      return map;
    } catch (err) {
      this.fail(err);
      return {};
    }
  }

  public async pullDocsCount(): Promise<number | null> {
    if (!this.isConfigured()) return null;
    try {
      const url = `${this.config.supabaseUrl}/rest/v1/atelier_documents?space_code=eq.${encodeURIComponent(
        this.config.spaceCode
      )}&select=id`;
      const res = await this.request(url);
      if (!res.ok) return null;
      const rows = (await res.json()) as { id: string }[];
      return Array.isArray(rows) ? rows.length : null;
    } catch {
      return null;
    }
  }

  public async pullAllRawDocuments(): Promise<unknown[]> {
    if (!this.isConfigured()) return [];
    try {
      const url = `${this.config.supabaseUrl}/rest/v1/atelier_documents?space_code=eq.${encodeURIComponent(
        this.config.spaceCode
      )}&select=*`;
      const res = await this.request(url);
      if (!res.ok) return [];
      const rows = (await res.json()) as unknown[];
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }
}

export const cloudSync = new DirectorioCloudSync();
