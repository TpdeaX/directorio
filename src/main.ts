import { getSession, signIn, signOut } from './services/cloudSession.ts';
import './style.css';
import { Icons } from './icons';
import { cloudSync, SUPABASE_SETUP_SQL } from './services/CloudSync';
import {
  mergeSharedRecents,
  readSharedRecents,
  recordSharedRecent,
  SHARED_RECENT_KEY,
  writeSharedRecents,
} from './services/SharedRecent';
import { bindCustomControls, renderCustomSelect, setCustomSelectValue } from './ui/CustomControls';
import { startSpotlightTour, type TourStep } from './ui/SpotlightTour';
import {
  buildCompanionSummary,
  buildDailyRoutePlan,
  computeInitials,
  DAILY_ROUTE_STORAGE_KEY,
  directoryStore,
  readArenaCatalogMeta,
  resolveEcoUrl,
  resolveEcosystemAppUrl,
  toggleDailyRouteStep,
} from './state/DirectoryStore';
import {
  CompanionSummary,
  DailyRouteStepId,
  DirectoryCategory,
  EcosystemScope,
} from './types';

interface DirectoryTileDef {
  id: string;
  title: string;
  prefix: string;
  category: Exclude<DirectoryCategory, 'all'>;
  accent: string;
  icon: (s?: number) => string;
  href: string;
  metric: (s: CompanionSummary) => string;
  isCustom?: boolean;
}

const DOMAIN_LABELS: Record<Exclude<DirectoryCategory, 'all'>, string> = {
  atelier: 'Atelier',
  universidad: 'UNUmbral',
  entrenamiento: 'OMNI ARENA',
  personal: 'Personal',
};

const APP_ICON = {
  directorio: Icons.link,
  atelier: Icons.bookOpen,
  unumbral: Icons.graduation,
  arena: Icons.gamepad,
};

const root = document.getElementById('app')!;
let editMode = false;
let showAddForm = false;
let showHidden = false;
let searchQuery = '';
let activeModal: 'none' | 'cloud' | 'profile' = 'none';
let cloudStatusMsg = '';
let cloudTab: 'conn' | 'backup' | 'sql' = 'conn';
let renderedModal: 'none' | 'cloud' | 'profile' = 'none';
const TOUR_SEEN_KEY = 'dir_tour_seen_v1';
const TOUR_STEPS: TourStep[] = [
  { selector: '.dir-daily-route-card', title: 'Ruta de Hoy (15 min)', body: 'Tres pasos cortos para hoy. Marca cada uno al terminarlo.' },
  { selector: '.dir-active-leg', title: 'Recientes y pendientes', body: 'Vuelve a lo último que abriste en cualquiera de las apps.' },
  { selector: '.dir-toolbar', title: 'Buscador y filtros', body: 'Pulsa / para buscar un módulo o filtra por app.' },
  { selector: '#dir-open-cloud', title: 'Nube y respaldo', body: 'Opcional: sincroniza entre equipos o descarga un .json. Sin conexión todo sigue guardado aquí.' },
  { selector: '.eco-switch', title: 'Barra del ecosistema', body: 'Cambia de app desde cualquier pantalla.' },
];
let remoteScopes: Partial<Record<EcosystemScope, { payload: unknown; updated_at: number }>> = {};
let remoteDocsCount: number | null = null;

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function customIcon(key: string): (s?: number) => string {
  if (key === 'book') return Icons.book;
  if (key === 'graduation') return Icons.graduation;
  if (key === 'gamepad') return Icons.gamepad;
  if (key === 'star') return Icons.star;
  if (key === 'bulb') return Icons.bulb;
  if (key === 'dumbbell') return Icons.dumbbell;
  return Icons.link;
}

function buildTiles(): DirectoryTileDef[] {
  const dir = directoryStore.get();

  const builtIns: DirectoryTileDef[] = [
    {
      id: 'mod-compass',
      title: 'Brújula Personal',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#7b2cbf',
      icon: Icons.compass,
      href: resolveEcosystemAppUrl('atelier', 'compass'),
      metric: () => 'Diario 3 min, Rueda, Metas 90d y Anti-hábitos',
    },
    {
      id: 'mod-studio',
      title: 'Cuaderno y PDF',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.tablet,
      href: resolveEcosystemAppUrl('atelier', 'studio'),
      metric: (s) => `${s.docsCount} ${s.docsCount === 1 ? 'documento' : 'documentos'}`,
    },
    {
      id: 'mod-reader',
      title: 'Biblioteca y RSVP',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.book,
      href: resolveEcosystemAppUrl('atelier', 'reader'),
      metric: () => 'Clásicos, lectura rápida WPM y síntesis',
    },
    {
      id: 'mod-calligraphy',
      title: 'Taller de Caligrafía',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.pen,
      href: resolveEcosystemAppUrl('atelier', 'calligraphy'),
      metric: () => '128 plantillas guiadas',
    },
    {
      id: 'mod-drawing',
      title: 'Taller de Dibujo',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.palette,
      href: resolveEcosystemAppUrl('atelier', 'drawing'),
      metric: () => '64 láminas + 12 retos',
    },
    {
      id: 'mod-typing',
      title: 'Mecanografía',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.keyboard,
      href: resolveEcosystemAppUrl('atelier', 'typing'),
      metric: () => 'Teclado visual y adaptativo',
    },
    {
      id: 'mod-language',
      title: 'Ortografía y Léxico',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.spell,
      href: resolveEcosystemAppUrl('atelier', 'language'),
      metric: () => '96 reglas, examen y léxico',
    },
    {
      id: 'mod-mindset',
      title: 'Criterio y Creatividad',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.bulb,
      href: resolveEcosystemAppUrl('atelier', 'mindset'),
      metric: () => 'Frases, SCAMPER y pensamiento lateral',
    },
    {
      id: 'mod-focuslab',
      title: 'Oratoria, SM-2 y Feynman',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.mic,
      href: resolveEcosystemAppUrl('atelier', 'focuslab'),
      metric: () => 'Muletillas, repetición espaciada y recall',
    },
    {
      id: 'mod-singing',
      title: 'Estudio de Canto',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.mic,
      href: resolveEcosystemAppUrl('atelier', 'singing'),
      metric: () => '34+ canciones, piano y oído',
    },
    {
      id: 'mod-calm',
      title: 'Centro de Calma',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#2d6a4f',
      icon: Icons.wind,
      href: resolveEcosystemAppUrl('atelier', 'calm'),
      metric: () => 'SOS Pánico, 5-4-3-2-1 y respiración',
    },
    {
      id: 'mod-critical',
      title: 'Pensamiento Crítico',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.scale,
      href: resolveEcosystemAppUrl('atelier', 'critical'),
      metric: () => '45 sesgos/falacias y matriz ponderada',
    },
    {
      id: 'mod-writing',
      title: 'Escritura Clara',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.feather,
      href: resolveEcosystemAppUrl('atelier', 'writing'),
      metric: () => 'Síntesis y analizador en vivo',
    },
    {
      id: 'mod-finance',
      title: 'Finanzas y Ahorro',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.wallet,
      href: resolveEcosystemAppUrl('atelier', 'finance'),
      metric: () => '50/30/20, metas e interés compuesto',
    },
    {
      id: 'mod-vitality',
      title: 'Postura Pro y Energía',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.activity,
      href: resolveEcosystemAppUrl('atelier', 'vitality'),
      metric: () => 'Monitor webcam, mapa corporal, 21d y nutrición',
    },
    {
      id: 'mod-career',
      title: 'Social y Carrera',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.briefcase,
      href: resolveEcosystemAppUrl('atelier', 'career'),
      metric: () => 'Negociación, entrevistas STAR y Brag Doc',
    },
    {
      id: 'mod-guides',
      title: 'Rutas y YouTube',
      prefix: 'Atelier Diario',
      category: 'atelier',
      accent: '#9a6b12',
      icon: Icons.playCircle,
      href: resolveEcosystemAppUrl('atelier', 'guides'),
      metric: () => 'Origami, dibujo, caligrafía y rutas YouTube',
    },
    {
      id: 'app-unumbral',
      title: 'UNUmbral Académico',
      prefix: 'App Universidad',
      category: 'universidad',
      accent: '#4d6b4a',
      icon: Icons.graduation,
      href: resolveEcosystemAppUrl('unumbral'),
      metric: (s) =>
        s.unumbralHasData
          ? `${s.unumbralCourses} cursos · ${s.unumbralPendingTasks} tareas`
          : 'Horario 12h, cursos, notas y asistencia',
    },
    {
      id: 'app-neurolab',
      title: 'NeuroNation++ Lab',
      prefix: 'OMNI ARENA · Cognitivo',
      category: 'entrenamiento',
      accent: '#335c7d',
      icon: Icons.brain,
      href: resolveEcosystemAppUrl('arena', 'neurolab'),
      metric: (s) =>
        s.arenaNeuroScore !== null
          ? `NeuroScore ${s.arenaNeuroScore}${s.arenaNeuroDailyDone ? ' · Hoy listo' : ' · Sesión diaria'}`
          : 'Test cognitivo, sesión diaria y 4 cursos',
    },
    {
      id: 'app-arena',
      title: 'OMNI ARENA 2D/3D',
      prefix: 'App Entrenamiento',
      category: 'entrenamiento',
      accent: '#335c7d',
      icon: Icons.gamepad,
      href: resolveEcosystemAppUrl('arena'),
      metric: (s) => {
        const meta = readArenaCatalogMeta();
        return s.arenaHasData && s.arenaSessions > 0
          ? `${s.arenaRank} (${s.arenaOverall}) · ${s.arenaSessions} partidas`
          : `${meta.total} disciplinas · ${meta.academies} academias`;
      },
    },
  ];

  const customs: DirectoryTileDef[] = dir.customLinks.map((c) => ({
    id: c.id,
    title: c.title,
    prefix: c.subtitle || 'Acceso Personal',
    category: c.category,
    accent: c.accent || '#7b2cbf',
    icon: customIcon(c.iconKey),
    href: c.url,
    metric: () => 'Enlace sincronizado en Supabase',
    isCustom: true,
  }));

  const map = new Map<string, DirectoryTileDef>([...builtIns, ...customs].map((t) => [t.id, t]));
  const ordered: DirectoryTileDef[] = [];
  dir.order.forEach((id) => {
    const found = map.get(id);
    if (found) {
      ordered.push(found);
      map.delete(id);
    }
  });
  map.forEach((rest) => ordered.push(rest));
  return ordered;
}

function cloudTabBtn(id: typeof cloudTab, label: string): string {
  return `<button type="button" class="dir-tab ${cloudTab === id ? 'is-active' : ''}" role="tab" aria-selected="${cloudTab === id}" data-cloud-tab="${id}">${label}</button>`;
}

function renderCloudModal(): string {
  const cfg = cloudSync.getConfig();
  return `
    <dialog class="dir-modal" id="dir-modal" aria-labelledby="dir-modal-title">
      <div class="dir-modal-head">
        <h2 id="dir-modal-title">Nube y respaldo</h2>
        <button type="button" class="dir-close-btn" data-close-modal aria-label="Cerrar">${Icons.closeX(16)}</button>
      </div>
      <div class="dir-filter-tabs" role="tablist">
        ${cloudTabBtn('conn', 'Conexión')}${cloudTabBtn('backup', 'Respaldo .json')}${cloudTabBtn('sql', 'SQL')}
      </div>
      <div class="dir-modal-body">
        <form class="dir-form" id="dir-cloud-form" data-cloud-panel="conn" ${cloudTab === 'conn' ? '' : 'hidden'}>
          <label>
            <span>Supabase Project URL</span>
            <input type="url" id="dir-sb-url" value="${esc(cfg.supabaseUrl)}" placeholder="Ej.: https://abcdefghijklmno.supabase.co" />
          </label>
          <label>
            <span>Supabase Anon Key</span>
            <input type="text" id="dir-sb-key" value="${esc(cfg.supabaseAnonKey)}" placeholder="Ej.: eyJhbGciOiJIUzI1NiIs…" />
          </label>
          <label>
            <span>Código de espacio (el mismo en todos tus equipos)</span>
            <input type="text" id="dir-sb-space" value="${esc(cfg.spaceCode)}" placeholder="Ej.: mi-espacio-2026" minlength="3" />
          </label>
          <label class="dir-inline-check">
            <input type="checkbox" id="dir-sb-auto" ${cfg.autoSync ? 'checked' : ''} />
            <span>Guardar automáticamente cada cambio</span>
          </label>
          <div class="dir-form-actions">
            <button type="button" class="dir-btn dir-btn-sm" id="dir-sb-copy-token">${Icons.link(14)}<span>Copiar llave rápida</span></button>
            <button type="button" class="dir-btn dir-btn-sm" id="dir-sb-paste-token">Pegar llave rápida</button>
          </div>
        </form>
        ${renderCloudSession()}
        <div data-cloud-panel="backup" ${cloudTab === 'backup' ? '' : 'hidden'}>
          <p class="dir-empty">El .json guarda la configuración del Directorio y los datos de las apps en este navegador. Al importar se restaura la configuración del Directorio.</p>
        </div>
        <div data-cloud-panel="sql" ${cloudTab === 'sql' ? '' : 'hidden'}>
          <p class="dir-empty">Primero crea tu usuario en Supabase (Authentication → Users) e inicia sesión aquí. Después pega el script en SQL Editor y pulsa Run: solo ese usuario podrá leer o escribir.</p>
          <div class="dir-form-actions">
            <button type="button" class="dir-btn" id="dir-copy-sql">Copiar SQL completo</button>
            <button type="button" class="dir-btn" id="dir-download-sql">${Icons.download(14)}<span>Descargar .sql</span></button>
          </div>
        </div>
      </div>
      <p class="dir-status-msg" role="status" ${cloudStatusMsg ? '' : 'hidden'}>${esc(cloudStatusMsg)}</p>
      <div class="dir-modal-foot">
        <button type="submit" form="dir-cloud-form" class="dir-btn dir-btn-primary">${Icons.cloud(15)}<span>Guardar y conectar</span></button>
        <button type="button" class="dir-btn" id="dir-sb-sync-now">${Icons.refresh(15)}<span>Sincronizar ahora</span></button>
        <button type="button" class="dir-btn" id="dir-export-all">${Icons.download(14)}<span>Exportar .json</span></button>
        <button type="button" class="dir-btn" id="dir-import-btn">${Icons.upload(14)}<span>Importar .json</span></button>
        <input type="file" id="dir-import-all" accept=".json,application/json" hidden />
      </div>
    </dialog>
  `;
}

function renderCloudSession(): string {
  if (!cloudSync.isConfigured()) return '';
  const current = getSession(cloudSync.getConfig().supabaseUrl);
  const hidden = cloudTab === 'conn' ? '' : 'hidden';
  if (current) {
    return `<div class="dir-form" data-cloud-panel="conn" ${hidden}>
      <p class="dir-empty">Sesión iniciada como <strong>${esc(current.email)}</strong></p>
      <div class="dir-form-actions"><button type="button" class="dir-btn dir-btn-sm" id="dir-logout">Cerrar sesión</button></div>
    </div>`;
  }
  return `<form class="dir-form" id="dir-login-form" data-cloud-panel="conn" ${hidden}>
    <label><span>Correo de tu usuario en Supabase</span>
      <input type="email" name="email" required autocomplete="username" placeholder="Ej.: tu@correo.com" /></label>
    <label><span>Contraseña</span>
      <input type="password" name="password" required autocomplete="current-password" placeholder="La que pusiste en Supabase" /></label>
    <div class="dir-form-actions"><button type="submit" class="dir-btn dir-btn-sm">Iniciar sesión</button></div>
  </form>`;
}

function renderProfileModal(): string {
  const dir = directoryStore.get();
  const theme = directoryStore.getTheme();
  const themeBtn = (id: 'day' | 'night', label: string) =>
    `<button type="button" class="dir-tab ${theme === id ? 'is-active' : ''}" data-set-theme="${id}" aria-pressed="${theme === id}">${label}</button>`;
  return `
    <dialog class="dir-modal" id="dir-modal" aria-labelledby="dir-modal-title">
      <div class="dir-modal-head">
        <h2 id="dir-modal-title">Perfil</h2>
        <button type="button" class="dir-close-btn" data-close-modal aria-label="Cerrar">${Icons.closeX(16)}</button>
      </div>
      <form class="dir-form dir-modal-body" id="dir-profile-form">
        <div class="dir-profile-preview">
          <span class="dir-avatar" id="dir-prof-avatar">${esc(dir.userInitials)}</span>
          <label>
            <span>Nombre visible</span>
            <input type="text" id="dir-prof-name" value="${esc(dir.userName)}" placeholder="Ej.: Ana Torres" required />
          </label>
        </div>
        <div class="dir-filter-tabs" role="group" aria-label="Tema">${themeBtn('day', 'Día')}${themeBtn('night', 'Noche')}</div>
      </form>
      <div class="dir-modal-foot">
        <button type="submit" form="dir-profile-form" class="dir-btn dir-btn-primary">${Icons.check(15)}<span>Guardar cambios</span></button>
        <button type="button" class="dir-btn" data-open-cloud>Abrir Nube</button>
        <button type="button" class="dir-btn" id="dir-reset-layout">Restaurar orden</button>
      </div>
    </dialog>
  `;
}

function setCloudStatus(message: string): void {
  cloudStatusMsg = message;
  const el = root.querySelector<HTMLElement>('.dir-status-msg');
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

function confirmDiscard(): boolean {
  const input = root.querySelector<HTMLInputElement>('#dir-prof-name');
  return !input || input.value === input.defaultValue || window.confirm('¿Descartar cambios del perfil?');
}

function closeModal(): void {
  if (!confirmDiscard()) return;
  activeModal = 'none';
  cloudStatusMsg = '';
  renderApp();
}

function cloudPillLabel(): string {
  if (!cloudSync.isConfigured()) return 'Conectar nube';
  return cloudSync.lastError ? 'Modo local' : `Nube · ${cloudSync.getConfig().spaceCode}`;
}

function downloadFile(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

async function syncWithSupabase(push = false, preferCloud = false): Promise<void> {
  if (!cloudSync.isConfigured()) return;
  const [scopes, docsCount] = await Promise.all([
    cloudSync.pullAllScopes(),
    cloudSync.pullDocsCount(),
  ]);
  remoteScopes = scopes;
  if (!cloudSync.lastError) {
    const merged = mergeSharedRecents(readSharedRecents(), scopes.shared_recent?.payload);
    writeSharedRecents(merged);
    if (merged.length && JSON.stringify(merged) !== JSON.stringify(scopes.shared_recent?.payload)) {
      void cloudSync.pushScope('shared_recent', merged);
    }
  }
  if (docsCount !== null) remoteDocsCount = docsCount;
  const remoteDir = scopes.directory_config?.payload as Parameters<typeof directoryStore.applyRemote>[0];
  if (remoteDir) {
    directoryStore.applyRemote(remoteDir, preferCloud);
  }
  // Se sube después de descargar: un equipo nuevo pisaría la nube con lo de fábrica.
  if (push && !cloudSync.lastError) await directoryStore.pushNow();
  directoryStore.setTheme(directoryStore.getTheme());
  renderApp();
}

function renderEcoSwitch(): string {
  return `
    <nav class="eco-switch" aria-label="Aplicaciones del ecosistema">
      <a class="eco-switch-link is-current" data-eco-app="directorio" aria-current="page" href="${esc(resolveEcoUrl('directorio'))}">
        <span class="eco-swatch is-dir" aria-hidden="true"></span>
        <span class="eco-label-full">Directorio</span><span class="eco-label-short">Directorio</span>
      </a>
      <a class="eco-switch-link" data-eco-app="atelier" href="${esc(resolveEcoUrl('atelier'))}">
        <span class="eco-swatch is-atelier" aria-hidden="true"></span>
        <span class="eco-label-full">Atelier Diario</span><span class="eco-label-short">Atelier</span>
      </a>
      <a class="eco-switch-link" data-eco-app="unumbral" href="${esc(resolveEcoUrl('unumbral'))}">
        <span class="eco-swatch is-unu" aria-hidden="true"></span>
        <span class="eco-label-full">UNUmbral</span><span class="eco-label-short">UNUmbral</span>
      </a>
      <a class="eco-switch-link" data-eco-app="arena" href="${esc(resolveEcoUrl('arena'))}">
        <span class="eco-swatch is-arena" aria-hidden="true"></span>
        <span class="eco-label-full">OMNI ARENA</span><span class="eco-label-short">Arena</span>
      </a>
    </nav>
  `;
}

function renderDailyRouteCard(summary: CompanionSummary): string {
  const plan = buildDailyRoutePlan(summary);
  const progressPct = Math.round((plan.completedCount / plan.steps.length) * 100);
  const allDone = plan.completedCount === plan.steps.length;

  return `
    <section class="dir-card dir-daily-route-card ${allDone ? 'is-complete' : ''}" aria-label="Ruta de Hoy, bloque de 15 minutos">
      <div class="dir-route-head">
        <h2>Ruta de Hoy · ${plan.totalMinutes} min</h2>
        <span class="dir-route-meta-tag">${esc(plan.periodLabel)} · ${plan.completedCount}/${plan.steps.length}</span>
      </div>

      <div class="dir-route-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${plan.steps.length}" aria-valuenow="${plan.completedCount}" aria-label="Progreso de la Ruta de Hoy">
        <div class="dir-route-progress-fill" style="width: ${progressPct}%;"></div>
      </div>

      <div class="dir-route-steps">
        ${plan.steps
          .map((step) => {
            const isNext = plan.nextStep?.id === step.id;
            const numLabel = `0${step.order}`;
            return `
              <article class="dir-route-step ${step.done ? 'is-done' : ''} ${isNext ? 'is-next' : ''}">
                <button
                  type="button"
                  class="dir-route-check ${step.done ? 'is-checked' : ''}"
                  data-route-toggle="${step.id}"
                  role="checkbox"
                  aria-checked="${step.done ? 'true' : 'false'}"
                  aria-label="Marcar control ${step.order} (${esc(step.title)}) como ${step.done ? 'pendiente' : 'completado'}"
                  title="${step.done ? 'Desmarcar control' : 'Marcar control completado'}"
                >
                  ${step.done ? Icons.check(15) : numLabel}
                </button>
                <div class="dir-route-step-body">
                  <h3>${esc(step.title)}</h3>
                  <p>${esc(step.pillar)} · ${step.minutes} min · ${esc(step.subtitle)}</p>
                </div>
                <a class="dir-route-step-action" href="${esc(step.href)}" title="${esc(step.cta)}">
                  <span>${step.done ? 'LISTO' : isNext ? 'Iniciar' : 'Abrir'}</span>
                  ${step.done ? '' : Icons.arrowRight(13)}
                </a>
              </article>
            `;
          })
          .join('')}
      </div>

      <div class="dir-route-foot">
        ${
          plan.nextStep
            ? `<span class="dir-route-meta-tag">Siguiente control: ${esc(plan.nextStep.title)}</span>
               <a class="dir-btn dir-btn-primary dir-btn-sm" href="${esc(plan.nextStep.href)}">
                 <span>Continuar</span>
                 ${Icons.arrowRight(14)}
               </a>`
            : `<span class="dir-route-done-badge">${Icons.check(15)}<span>Bloque de 15 min completado</span></span>`
        }
      </div>
    </section>
  `;
}

function renderApp(): void {
  const theme = directoryStore.getTheme();
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'night' ? '#0F1311' : '#FAFBF8');
  }

  const dir = directoryStore.get();
  const configured = cloudSync.isConfigured();

  const summary = buildCompanionSummary(remoteScopes, remoteDocsCount);
  const tiles = buildTiles();
  const q = searchQuery.trim().toLowerCase();
  const visible = tiles.filter((t) => {
    const isHidden = dir.hiddenIds.includes(t.id);
    if (!editMode && !showHidden && isHidden) return false;
    if (dir.activeCategory !== 'all' && t.category !== dir.activeCategory) return false;
    if (q) {
      const hay = `${t.title} ${t.prefix} ${t.metric(summary)} ${DOMAIN_LABELS[t.category]}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  visible.sort((a, b) => {
    const ap = dir.pinnedIds.includes(a.id) ? 0 : 1;
    const bp = dir.pinnedIds.includes(b.id) ? 0 : 1;
    return ap - bp;
  });

  const atelierCount = tiles.filter((t) => t.category === 'atelier').length;
  const tabs: { id: DirectoryCategory; label: string }[] = [
    { id: 'all', label: `Todos (${tiles.length})` },
    { id: 'atelier', label: `Atelier (${atelierCount})` },
    { id: 'universidad', label: 'Universidad' },
    { id: 'entrenamiento', label: 'Arena & NeuroLab' },
    { id: 'personal', label: 'Mis Accesos' },
  ];

  const todayLabel = new Intl.DateTimeFormat('es-PE', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  }).format(new Date());

  const emptyOriginNote =
    'Sin datos de esta app en este origen. Abre la app o conecta Supabase para ver el pulso en vivo.';

  root.innerHTML = `
    <div class="dir-shell">
      ${renderEcoSwitch()}
      <header class="dir-topbar">
        <div class="dir-topbar-main">
          <div class="dir-brand">
            <span class="dir-start-mark" aria-hidden="true">
              <span class="dir-start-tri"></span>
            </span>
            <div class="dir-brand-copy">
              <span class="dir-brand-name">${esc(dir.ecosystemTitle)}</span>
              <span class="dir-brand-sub">${esc(dir.ecosystemSubtitle)}</span>
            </div>
          </div>

          <div class="dir-topbar-actions">
            <button type="button" class="dir-cloud-pill ${configured ? 'is-live' : ''} ${cloudSync.lastError ? 'is-err' : ''}" id="dir-open-cloud" title="${esc(cloudSync.lastError || 'Nube y respaldo')}">
              ${Icons.cloud(14)}
              <span>${esc(cloudPillLabel())}</span>
            </button>

            <button type="button" class="dir-btn dir-btn-sm dir-theme-btn" id="dir-theme-toggle" title="${theme === 'day' ? 'Cambiar a modo noche' : 'Cambiar a modo día'}" aria-pressed="${theme === 'night'}">
              ${theme === 'day' ? Icons.moon(15) : Icons.sun(15)}
              <span>${theme === 'day' ? 'Día' : 'Noche'}</span>
            </button>

            <button type="button" class="dir-profile-chip" id="dir-open-profile" title="Editar perfil">
              <span class="dir-avatar">${esc(dir.userInitials)}</span>
              <span class="dir-profile-meta">
                <strong>${esc(dir.userName)}</strong>
              </span>
              ${Icons.chevronDown(13)}
            </button>

            <a class="dir-sos-btn" href="${esc(resolveEcosystemAppUrl('atelier', 'calm?sos=1'))}" title="Abrir contención inmediata SOS Pánico">
              ${Icons.heartPulse(14)}
              <span>SOS Calma</span>
            </a>

            <button type="button" class="dir-btn dir-btn-sm dir-help-btn" id="dir-tour-btn" title="Guía paso a paso" aria-label="Guía paso a paso">?</button>
          </div>
        </div>
      </header>

      <main class="dir-main">
        <aside class="dir-course-col" aria-label="Curso activo de hoy">
          <div class="dir-course-header">
            <h1>Curso de Hoy</h1>
            <span class="dir-course-pill">${esc(todayLabel)}</span>
          </div>

          ${renderDailyRouteCard(summary)}

          <section class="dir-active-leg" aria-label="Recientes del ecosistema">
            <div class="dir-leg-head">
              <h2>Recientes del ecosistema</h2>
              ${summary.atelierResume ? `<span class="dir-leg-time">${esc(summary.atelierResume.timeLabel)}</span>` : ''}
            </div>
            ${
              summary.atelierResume
                ? `
              <div class="dir-cockpit-resume">
                <strong>${esc(summary.atelierResume.label)}</strong>
                <p>${esc(summary.atelierResume.detail)}</p>
                <div>
                  <a class="dir-btn dir-btn-primary dir-btn-sm" href="${esc(summary.atelierResume.href)}">Retomar sesión ${Icons.arrowRight(14)}</a>
                </div>
              </div>`
                : ''
            }
            ${
              summary.sharedRecent.length > 0
                ? `<ul class="dir-recent-list">${summary.sharedRecent
                    .map(
                      (r) => `
                    <li><a class="dir-recent-item" href="${esc(r.href)}">
                      <span aria-hidden="true">${APP_ICON[r.app](16)}</span>
                      <span class="dir-recent-copy"><strong>${esc(r.title)}</strong>${r.subtitle ? `<small>${esc(r.subtitle)}</small>` : ''}</span>
                      <small>${esc(r.timeLabel)}</small>
                    </a></li>`
                    )
                    .join('')}</ul>`
                : summary.atelierResume
                  ? ''
                  : '<p class="dir-empty">Aún no hay actividad. Lo que abras en cualquier app aparecerá aquí.</p>'
            }
          </section>

          <section class="dir-hero-kpis" aria-label="Métricas del ecosistema">
            <div class="dir-kpi"><span>Atelier Hoy</span><strong>${summary.atelierHasData ? `${summary.atelierTodayDone}/${summary.atelierTotalModules}` : '--'}</strong></div>
            <div class="dir-kpi"><span>Cursos UNU</span><strong>${summary.unumbralHasData ? summary.unumbralCourses : '--'}</strong></div>
            <div class="dir-kpi"><span>OMNI ARENA</span><strong>${summary.arenaHasData ? esc(summary.arenaRank) : '--'}</strong></div>
            <div class="dir-kpi"><span>NeuroScore</span><strong>${summary.arenaNeuroScore !== null ? summary.arenaNeuroScore : '--'}</strong></div>
          </section>

          <article class="dir-card">
            <div class="dir-card-head">
              <h2>Pendientes y a medias (${summary.pendingItems.length})</h2>
              <span class="dir-route-meta-tag">Retomar</span>
            </div>
            <div class="dir-cockpit-list">
              ${
                summary.pendingItems.length > 0
                  ? summary.pendingItems
                      .map(
                        (item) => `
                    <a class="dir-cockpit-item ${item.priority === 'high' ? 'is-priority' : ''}" href="${esc(item.href)}">
                      <div class="dir-cockpit-item-top">
                        <strong>${esc(item.title)}</strong>
                        <span class="dir-cockpit-badge">${esc(item.badge)}</span>
                      </div>
                      <span class="dir-cockpit-sub">${esc(item.subtitle)}</span>
                      <span class="dir-cockpit-cta">${esc(item.cta)}</span>
                    </a>`
                      )
                      .join('')
                  : '<p class="dir-empty" style="margin:0;">Sin pendientes a medias en este momento.</p>'
              }
            </div>
          </article>

          <article class="dir-card">
            <div class="dir-card-head">
              <h2>Recomendado ahora</h2>
              <span class="dir-route-meta-tag">Según hora</span>
            </div>
            <div class="dir-cockpit-list">
              ${summary.recommendedItems
                .map(
                  (rec) => `
                <a class="dir-cockpit-item" href="${esc(rec.href)}">
                  <div class="dir-cockpit-item-top">
                    <strong>${esc(rec.title)}</strong>
                    <span class="dir-cockpit-badge">${esc(rec.badge)}</span>
                  </div>
                  <span class="dir-cockpit-sub">${esc(rec.subtitle)}</span>
                  <span class="dir-cockpit-cta">${esc(rec.cta)}</span>
                </a>`
                )
                .join('')}
            </div>
          </article>
        </aside>

        <section class="dir-terrain-col" aria-label="Catálogo del ecosistema">
          <div class="dir-toolbar">
            <div class="dir-filter-tabs" role="tablist">
              ${tabs
                .map(
                  (t) => `
                <button type="button" class="dir-tab ${dir.activeCategory === t.id ? 'is-active' : ''}" data-cat="${t.id}" role="tab" aria-selected="${dir.activeCategory === t.id ? 'true' : 'false'}">
                  ${t.label}
                </button>`
                )
                .join('')}
            </div>

            <div class="dir-toolbar-right">
              <div class="dir-search-wrap">
                <input
                  type="search"
                  id="dir-search"
                  class="dir-search-input"
                  value="${esc(searchQuery)}"
                  placeholder="Ej.: dibujo"
                  aria-label="Buscar módulo o acceso"
                />
                ${
                  searchQuery
                    ? `<button type="button" class="dir-search-clear" id="dir-clear-search" aria-label="Limpiar búsqueda">${Icons.closeX(13)}</button>`
                    : `<span class="dir-search-kbd" aria-hidden="true">/</span>`
                }
              </div>
              <button type="button" class="dir-btn dir-btn-sm" id="dir-toggle-add">${Icons.plus(14)}<span>Nuevo acceso</span></button>
              <button type="button" class="dir-btn dir-btn-sm ${editMode ? 'dir-btn-primary' : ''}" id="dir-toggle-edit">
                ${Icons.sliders(14)}<span>${editMode ? 'Listo' : 'Personalizar'}</span>
              </button>
            </div>
          </div>

          ${
            showAddForm
              ? `
            <form class="dir-card dir-form" id="dir-add-link-form">
              <div class="dir-card-head">
                <h2>Agregar acceso directo al Directorio</h2>
                <button type="button" class="dir-btn dir-btn-sm" id="dir-cancel-add">Cerrar</button>
              </div>
              <div class="dir-preset-row">
                <span class="dir-preset-label">Plantilla rápida:</span>
                <button type="button" class="dir-preset-chip" id="dir-preset-workout">
                  ${Icons.dumbbell(14)}
                  <span>Mi app de ejercicio en casa</span>
                </button>
              </div>
              <div class="dir-custom-form-grid">
                <label>
                  <span>Nombre del módulo o enlace</span>
                  <input type="text" id="dir-new-title" required placeholder="Ej.: Portal UNU" />
                </label>
                <label>
                  <span>Subtítulo</span>
                  <input type="text" id="dir-new-sub" placeholder="Ej.: Matrícula y notas" />
                </label>
                <label>
                  <span>URL completa</span>
                  <input type="url" id="dir-new-url" required placeholder="Ej.: https://www.unu.edu.pe" />
                </label>
                <div class="dir-field">
                  <span>Categoría</span>
                  ${renderCustomSelect({
                    id: 'dir-new-cat',
                    value: 'personal',
                    ariaLabel: 'Categoría',
                    options: [
                      { value: 'personal', label: 'Mis Accesos' },
                      { value: 'universidad', label: 'Universidad' },
                      { value: 'atelier', label: 'Atelier Diario' },
                      { value: 'entrenamiento', label: 'Entrenamiento' },
                    ],
                  })}
                </div>
                <label>
                  <span>Color del indicador</span>
                  <input type="color" id="dir-new-color" value="#7b2cbf" />
                </label>
              </div>
              <div class="dir-form-actions">
                <button type="submit" class="dir-btn dir-btn-primary">${Icons.check(15)}<span>Guardar en Directorio</span></button>
              </div>
            </form>`
              : ''
          }

          ${
            editMode && dir.hiddenIds.length > 0
              ? `
            <div class="dir-card dir-form-actions" style="justify-content:space-between;align-items:center;">
              <span class="dir-empty" style="margin:0;">Hay ${dir.hiddenIds.length} módulos ocultos.</span>
              <button type="button" class="dir-btn dir-btn-sm" id="dir-toggle-hidden">${showHidden ? 'Ocultar lista' : 'Mostrar ocultos'}</button>
            </div>`
              : ''
          }

          <section class="dir-grid" aria-label="Módulos del ecosistema">
            ${
              visible.length > 0
                ? visible
                    .map((tile) => {
                      const pinned = dir.pinnedIds.includes(tile.id);
                      const hidden = dir.hiddenIds.includes(tile.id);
                      return `
                        <article class="dir-tile ${pinned ? 'is-pinned' : ''} ${hidden ? 'is-hidden-preview' : ''}" data-domain="${tile.category}" ${tile.isCustom ? 'data-custom' : ''}>
                          <a class="dir-tile-open" href="${esc(tile.href)}">
                            <div class="dir-tile-head">
                              <span class="dir-domain-pill">${esc(DOMAIN_LABELS[tile.category])}</span>
                              <div style="display:flex;align-items:center;gap:6px;">
                                ${pinned ? `<span class="dir-pin-dot" title="Fijado arriba">${Icons.star(14)}</span>` : ''}
                                <span class="dir-tile-icon-box" aria-hidden="true">${tile.icon(16)}</span>
                              </div>
                            </div>
                            <div class="dir-tile-copy">
                              <h3 class="dir-tile-title">${esc(tile.title)}</h3>
                              <p class="dir-tile-metric">${esc(tile.metric(summary))}</p>
                            </div>
                            <div class="dir-tile-foot">
                              <span>${esc(tile.prefix)}</span>
                              <span class="dir-tile-go">Abrir →</span>
                            </div>
                          </a>
                          ${
                            editMode
                              ? `
                            <div class="dir-tile-controls">
                              <button type="button" class="dir-ctrl-btn ${pinned ? 'is-active' : ''}" data-pin="${tile.id}" title="Fijar arriba">${Icons.star(14)}</button>
                              <button type="button" class="dir-ctrl-btn" data-move-up="${tile.id}" title="Subir">${Icons.arrowUp(14)}</button>
                              <button type="button" class="dir-ctrl-btn" data-move-down="${tile.id}" title="Bajar">${Icons.arrowDown(14)}</button>
                              <button type="button" class="dir-ctrl-btn" data-hide="${tile.id}" title="${hidden ? 'Mostrar' : 'Ocultar'}">${hidden ? Icons.eye(14) : Icons.eyeOff(14)}</button>
                              ${
                                tile.isCustom
                                  ? `<button type="button" class="dir-ctrl-btn is-danger" data-del-custom="${tile.id}" title="Eliminar enlace">${Icons.trash(14)}</button>`
                                  : ''
                              }
                            </div>`
                              : ''
                          }
                        </article>`;
                    })
                    .join('')
                : `<div class="dir-card" style="grid-column:1 / -1;">
                     <p class="dir-empty" style="margin:0 0 10px;">Sin coincidencias para "${esc(searchQuery)}".</p>
                     <button type="button" class="dir-btn dir-btn-sm" id="dir-reset-search">Limpiar filtro</button>
                   </div>`
            }
          </section>

          <section class="dir-overview-grid" aria-label="Resumen por aplicación">
            <div class="dir-card">
              <div class="dir-card-head">
                <h2>Pulso de Atelier Diario</h2>
                <a class="dir-btn dir-btn-sm" href="${esc(resolveEcosystemAppUrl('atelier', 'studio'))}">Abrir Cuaderno</a>
              </div>
              ${
                summary.atelierHasData
                  ? `
                    <p class="dir-origin-meta">Racha ${summary.atelierStreak} ${summary.atelierStreak === 1 ? 'día' : 'días'} · ${summary.atelierTodayDone}/${summary.atelierTotalModules} hábitos hoy</p>
                    <div class="dir-stat-grid">
                      <div class="dir-stat-box"><span>Hábitos hoy</span><strong>${summary.atelierTodayDone}/${summary.atelierTotalModules}</strong></div>
                      <div class="dir-stat-box"><span>Racha</span><strong>${summary.atelierStreak}d</strong></div>
                      <div class="dir-stat-box"><span>Documentos</span><strong>${summary.docsCount}</strong></div>
                    </div>`
                  : `
                    <div class="dir-origin-note">
                      <p>${emptyOriginNote}</p>
                      ${!configured ? `<button type="button" class="dir-btn dir-btn-sm" data-open-cloud>Configurar Nube</button>` : ''}
                    </div>`
              }
            </div>

            <div class="dir-card">
              <div class="dir-card-head">
                <h2>UNUmbral y OMNI ARENA</h2>
                <a class="dir-btn dir-btn-sm" href="${esc(resolveEcosystemAppUrl('unumbral'))}">Ir a UNUmbral</a>
              </div>
              ${
                summary.unumbralHasData || summary.arenaHasData
                  ? `
                    <div class="dir-stat-grid">
                      <div class="dir-stat-box"><span>Cursos UNU</span><strong>${summary.unumbralHasData ? summary.unumbralCourses : '--'}</strong></div>
                      <div class="dir-stat-box"><span>Tareas pend.</span><strong>${summary.unumbralHasData ? summary.unumbralPendingTasks : '--'}</strong></div>
                      <div class="dir-stat-box"><span>Rango Arena</span><strong>${summary.arenaHasData ? `${esc(summary.arenaRank)} (${summary.arenaOverall})` : '--'}</strong></div>
                      <div class="dir-stat-box"><span>NeuroScore</span><strong>${summary.arenaNeuroScore !== null ? summary.arenaNeuroScore : '--'}</strong></div>
                    </div>`
                  : `
                    <div class="dir-origin-note">
                      <p>${emptyOriginNote}</p>
                      ${!configured ? `<button type="button" class="dir-btn dir-btn-sm" data-open-cloud>Configurar Nube</button>` : ''}
                    </div>`
              }
            </div>
          </section>
        </section>
      </main>

      ${activeModal === 'cloud' ? renderCloudModal() : activeModal === 'profile' ? renderProfileModal() : ''}
    </div>
  `;

  bindEvents();
  bindCustomControls(root);

  const modal = root.querySelector<HTMLDialogElement>('#dir-modal');
  if (modal) {
    // Solo anima al abrir, no en cada re-render.
    if (renderedModal !== activeModal) modal.classList.add('is-entering');
    modal.showModal();
  }
  renderedModal = activeModal;
}

function bindEvents(): void {
  const searchInput = root.querySelector('#dir-search') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    const pos = searchInput.selectionStart ?? searchInput.value.length;
    searchQuery = searchInput.value;
    renderApp();
    const nextInput = root.querySelector('#dir-search') as HTMLInputElement | null;
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(pos, pos);
    }
  });

  root.querySelector('#dir-clear-search')?.addEventListener('click', () => {
    searchQuery = '';
    renderApp();
    (root.querySelector('#dir-search') as HTMLInputElement | null)?.focus();
  });

  root.querySelector('#dir-reset-search')?.addEventListener('click', () => {
    searchQuery = '';
    directoryStore.setCategory('all');
  });

  root.querySelector('#dir-open-cloud')?.addEventListener('click', () => {
    activeModal = 'cloud';
    renderApp();
  });
  root.querySelector('#dir-tour-btn')?.addEventListener('click', () => {
    startSpotlightTour(TOUR_STEPS, root, () => root.querySelector<HTMLElement>('#dir-tour-btn')?.focus());
  });
  root.querySelectorAll<HTMLAnchorElement>('.dir-tile[data-custom] .dir-tile-open').forEach((a) => {
    a.addEventListener('click', () => {
      const link = directoryStore.get().customLinks.find((c) => c.url === a.getAttribute('href'));
      if (!link) return;
      const list = recordSharedRecent({
        app: 'directorio', id: link.id, title: link.title, subtitle: link.subtitle, href: link.url, updatedAt: Date.now(),
      });
      if (cloudSync.getConfig().autoSync) void cloudSync.pushScope('shared_recent', list);
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-open-cloud]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!confirmDiscard()) return;
      activeModal = 'cloud';
      renderApp();
    });
  });
  root.querySelector('#dir-open-profile')?.addEventListener('click', () => {
    activeModal = 'profile';
    renderApp();
  });
  root.querySelector('#dir-theme-toggle')?.addEventListener('click', () => {
    const next = directoryStore.getTheme() === 'day' ? 'night' : 'day';
    directoryStore.setTheme(next);
    renderApp();
  });
  root.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      directoryStore.setCategory(btn.dataset.cat as DirectoryCategory);
    });
  });
  root.querySelector('#dir-toggle-edit')?.addEventListener('click', () => {
    editMode = !editMode;
    renderApp();
  });
  root.querySelector('#dir-toggle-add')?.addEventListener('click', () => {
    showAddForm = !showAddForm;
    renderApp();
  });
  root.querySelector('#dir-cancel-add')?.addEventListener('click', () => {
    showAddForm = false;
    renderApp();
  });
  root.querySelector('#dir-toggle-hidden')?.addEventListener('click', () => {
    showHidden = !showHidden;
    renderApp();
  });

  root.querySelectorAll<HTMLButtonElement>('[data-route-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const stepId = btn.dataset.routeToggle as DailyRouteStepId | undefined;
      if (!stepId) return;
      toggleDailyRouteStep(stepId);
      renderApp();
    });
  });

  root.querySelector('#dir-preset-workout')?.addEventListener('click', () => {
    const form = root.querySelector('#dir-add-link-form') as HTMLFormElement | null;
    const titleInput = root.querySelector('#dir-new-title') as HTMLInputElement | null;
    const subInput = root.querySelector('#dir-new-sub') as HTMLInputElement | null;
    const colorInput = root.querySelector('#dir-new-color') as HTMLInputElement | null;
    const urlInput = root.querySelector('#dir-new-url') as HTMLInputElement | null;
    if (titleInput) titleInput.value = 'Ejercicio en casa';
    if (subInput) subInput.value = 'Rutina externa sin máquinas';
    setCustomSelectValue(root, 'dir-new-cat', 'personal');
    if (colorInput) colorInput.value = '#4d6b4a';
    if (form) form.dataset.presetIcon = 'dumbbell';
    if (urlInput) {
      urlInput.placeholder = 'https://tu-app-o-playlist-de-ejercicio...';
      urlInput.focus();
    }
  });

  root.querySelector('#dir-add-link-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const title = (root.querySelector('#dir-new-title') as HTMLInputElement).value;
    const subtitle = (root.querySelector('#dir-new-sub') as HTMLInputElement).value;
    const url = (root.querySelector('#dir-new-url') as HTMLInputElement).value;
    const category = (root.querySelector('#dir-new-cat') as HTMLInputElement).value as Exclude<
      DirectoryCategory,
      'all'
    >;
    const accent = (root.querySelector('#dir-new-color') as HTMLInputElement).value;
    const iconKey =
      form.dataset.presetIcon === 'dumbbell' ||
      /ejercicio|entreno|rutina|workout/i.test(`${title} ${subtitle}`)
        ? 'dumbbell'
        : category === 'universidad'
          ? 'graduation'
          : category === 'entrenamiento'
            ? 'gamepad'
            : 'link';
    directoryStore.addCustomLink({
      title,
      subtitle,
      url,
      category,
      accent,
      iconKey,
    });
    showAddForm = false;
  });

  root.querySelectorAll<HTMLButtonElement>('[data-pin]').forEach((b) => {
    b.addEventListener('click', () => directoryStore.togglePin(b.dataset.pin!));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-hide]').forEach((b) => {
    b.addEventListener('click', () => directoryStore.toggleHidden(b.dataset.hide!));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-move-up]').forEach((b) => {
    b.addEventListener('click', () => directoryStore.moveItem(b.dataset.moveUp!, -1));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-move-down]').forEach((b) => {
    b.addEventListener('click', () => directoryStore.moveItem(b.dataset.moveDown!, 1));
  });
  root.querySelectorAll<HTMLButtonElement>('[data-del-custom]').forEach((b) => {
    b.addEventListener('click', () => {
      if (window.confirm('¿Eliminar este acceso del Directorio?')) directoryStore.removeCustomLink(b.dataset.delCustom!);
    });
  });

  // Modals
  root.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModal));
  const modal = root.querySelector<HTMLDialogElement>('#dir-modal');
  modal?.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeModal();
  });
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  root.querySelectorAll<HTMLButtonElement>('[data-cloud-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cloudTab = btn.dataset.cloudTab as typeof cloudTab;
      // Sin re-render para no perder lo escrito en Conexión.
      root.querySelectorAll<HTMLElement>('[data-cloud-panel]').forEach((p) => {
        p.hidden = p.dataset.cloudPanel !== cloudTab;
      });
      root.querySelectorAll<HTMLElement>('[data-cloud-tab]').forEach((t) => {
        t.classList.toggle('is-active', t === btn);
        t.setAttribute('aria-selected', String(t === btn));
      });
    });
  });
  root.querySelector('#dir-import-btn')?.addEventListener('click', () => {
    root.querySelector<HTMLInputElement>('#dir-import-all')?.click();
  });
  root.querySelector<HTMLInputElement>('#dir-prof-name')?.addEventListener('input', (e) => {
    root.querySelector('#dir-prof-avatar')!.textContent = computeInitials((e.target as HTMLInputElement).value);
  });
  root.querySelectorAll<HTMLButtonElement>('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      directoryStore.setTheme(btn.dataset.setTheme as 'day' | 'night');
      root.querySelectorAll<HTMLElement>('[data-set-theme]').forEach((t) => {
        t.classList.toggle('is-active', t === btn);
        t.setAttribute('aria-pressed', String(t === btn));
      });
    });
  });

  root.querySelector('#dir-cloud-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    cloudSync.saveConfig({
      supabaseUrl: (root.querySelector('#dir-sb-url') as HTMLInputElement).value,
      supabaseAnonKey: (root.querySelector('#dir-sb-key') as HTMLInputElement).value,
      spaceCode: (root.querySelector('#dir-sb-space') as HTMLInputElement).value,
      autoSync: (root.querySelector('#dir-sb-auto') as HTMLInputElement).checked,
    });
    setCloudStatus('Probando conexión con Supabase…');
    const res = await cloudSync.testConnection();
    cloudStatusMsg = res.message;
    if (res.ok) {
      await syncWithSupabase(true);
    }
    renderApp();
  });

  root.querySelector<HTMLFormElement>('#dir-login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget as HTMLFormElement);
    setCloudStatus('Iniciando sesión…');
    const res = await signIn(cloudSync.getConfig(), String(data.get('email')), String(data.get('password')));
    // Con la contraseña mala no se repinta: se perdería lo escrito.
    if (!res.ok) return setCloudStatus(res.message);
    cloudStatusMsg = res.message;
    await syncWithSupabase(false, window.confirm('¿Usar en este equipo lo que hay en la nube?\n\nAceptar: reemplaza lo de aquí.\nCancelar: gana lo más reciente y lo de aquí puede subir encima.'));
    renderApp();
  });

  root.querySelector('#dir-logout')?.addEventListener('click', () => {
    if (!window.confirm('¿Cerrar sesión? Dejará de sincronizar hasta que vuelvas a entrar, también en tus otras apps web de este navegador.')) return;
    signOut(cloudSync.getConfig());
    cloudStatusMsg = 'Sesión cerrada.';
    renderApp();
  });

  root.querySelector('#dir-sb-sync-now')?.addEventListener('click', async () => {
    if (!cloudSync.isConfigured()) {
      setCloudStatus('Primero completa URL, Anon Key y código en Conexión.');
      return;
    }
    setCloudStatus('Sincronizando…');
    await syncWithSupabase(true);
    cloudStatusMsg = cloudSync.lastError || 'Directorio sincronizado.';
    renderApp();
  });

  root.querySelector('#dir-sb-copy-token')?.addEventListener('click', async () => {
    const token = cloudSync.exportConfigToken();
    try {
      await navigator.clipboard.writeText(token);
      cloudStatusMsg = 'Llave rápida copiada al portapapeles.';
    } catch {
      window.prompt('Copia esta llave rápida para pegarla en otra app:', token);
    }
    renderApp();
  });

  root.querySelector('#dir-sb-paste-token')?.addEventListener('click', () => {
    const raw = window.prompt('Pega aquí la llave rápida JSON:');
    if (!raw) return;
    if (cloudSync.importConfigToken(raw)) {
      cloudStatusMsg = 'Llave importada. Sincronizando...';
      void syncWithSupabase(false);
    } else {
      cloudStatusMsg = 'Llave inválida. Revisa el JSON.';
    }
    renderApp();
  });

  const downloadSql = () => downloadFile('supabase_setup.sql', SUPABASE_SETUP_SQL, 'text/plain');
  root.querySelector('#dir-download-sql')?.addEventListener('click', downloadSql);
  root.querySelector('#dir-copy-sql')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
      setCloudStatus('SQL copiado al portapapeles.');
    } catch {
      downloadSql();
      setCloudStatus('El navegador no permitió copiar: se descargó supabase_setup.sql.');
    }
  });

  root.querySelector('#dir-export-all')?.addEventListener('click', async () => {
    const remoteDocs = await cloudSync.pullAllRawDocuments();
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'directorio-ecosistema',
      directory_config: directoryStore.get(),
      remote_scopes: remoteScopes,
      atelier_documents: remoteDocs,
      local: {
        atelier_profile:
          localStorage.getItem('atelier_diario_profile_v1') ||
          localStorage.getItem('atelier_profile_v2'),
        arena_profile: localStorage.getItem('omni_arena_profile_v1'),
        unumbral_snapshot:
          localStorage.getItem('unumbral_last_snapshot_v1') ||
          localStorage.getItem('atelier_umbral_snapshot_v1'),
      },
    };
    downloadFile(
      `ecosistema-respaldo-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
    cloudStatusMsg = 'Archivo .json completo descargado.';
    renderApp();
  });

  root.querySelector('#dir-import-all')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as {
        directory_config?: Parameters<typeof directoryStore.applyRemote>[0];
      };
      if (parsed.directory_config) {
        parsed.directory_config.updatedAt = Date.now();
        directoryStore.applyRemote(parsed.directory_config);
        await directoryStore.pushNow();
      }
      cloudStatusMsg = 'Configuración del Directorio importada y sincronizada.';
    } catch {
      cloudStatusMsg = 'No se pudo leer el archivo .json.';
    }
    renderApp();
  });

  root.querySelector('#dir-profile-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const userName = (root.querySelector('#dir-prof-name') as HTMLInputElement).value;
    activeModal = 'none';
    directoryStore.updateIdentity({ userName });
  });

  root.querySelector('#dir-reset-layout')?.addEventListener('click', () => {
    if (!window.confirm('¿Restaurar el orden original? Se quitan fijados y ocultos.')) return;
    activeModal = 'none';
    directoryStore.resetLayout();
  });
}

window.addEventListener('keydown', (e) => {
  const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
  const isTyping = activeTag === 'input' || activeTag === 'textarea';
  if (((e.key === '/' && !isTyping) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) && activeModal === 'none') {
    e.preventDefault();
    (root.querySelector('#dir-search') as HTMLInputElement | null)?.focus();
  }
});

directoryStore.subscribe(() => renderApp());
cloudSync.onStatusChange(() => {
  const pill = root.querySelector('#dir-open-cloud span');
  if (pill) pill.textContent = cloudPillLabel();
});

directoryStore.applyIncomingEcoTheme();
window.addEventListener('storage', (e) => {
  if (activeModal !== 'cloud' && (e.key === 'umbral-theme' || e.key === DAILY_ROUTE_STORAGE_KEY || e.key === SHARED_RECENT_KEY)) {
    renderApp();
  }
});
document.addEventListener('visibilitychange', () => {
  // Con la nube abierta no se repinta: al volver de copiar la contraseña se perdería lo escrito.
  if (!document.hidden && activeModal !== 'cloud') {
    renderApp();
  }
});

renderApp();
void syncWithSupabase(false);

try {
  if (!localStorage.getItem(TOUR_SEEN_KEY)) {
    localStorage.setItem(TOUR_SEEN_KEY, '1');
    startSpotlightTour(TOUR_STEPS, root);
  }
} catch {
  // Sin almacenamiento no se abre solo; queda el botón "?".
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
