import { getSession, SESSION_KEY, signIn, signOut } from './services/cloudSession.ts';
import './style.css';
import { Icons } from './icons.ts';
import { cloudSync, SUPABASE_SETUP_SQL } from './services/CloudSync.ts';
import { captureErrors, countNotebooks, logError, readErrors, readUmbralDb } from './services/localData.ts';
import {
  mergeSharedRecents,
  readSharedRecents,
  recordSharedRecent,
  SHARED_RECENT_KEY,
  writeSharedRecents,
} from './services/SharedRecent.ts';
import { bindCustomControls, renderCustomSelect } from './ui/CustomControls.ts';
import { ask, confirmAction } from './ui/dialogs.ts';
import { closeSpotlightTour, startSpotlightTour, type TourStep } from './ui/SpotlightTour.ts';
import {
  buildCompanionSummary,
  buildDailyRoutePlan,
  computeInitials,
  DAILY_ROUTE_STORAGE_KEY,
  DIRECTORY_STORAGE_KEY,
  directoryStore,
  isDirectoryConfig,
  localizeHref,
  previewReplace,
  readArenaCatalogMeta,
  recordRoute,
  resolveEcoUrl,
  resolveEcosystemAppUrl,
  toggleDailyRouteStep,
  type LocalData,
} from './state/DirectoryStore.ts';
import type {
  CompanionSummary,
  DailyRouteStepId,
  DirectoryCategory,
  DirectoryConfig,
  EcoAppId,
  EcosystemScope,
} from './types.ts';

// Los define vite.config.ts al compilar.
declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;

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

const SWATCHES = [
  ['#7b2cbf', 'Morado'],
  ['#335c7d', 'Azul'],
  ['#4d6b4a', 'Verde'],
  ['#9a6b12', 'Ocre'],
  ['#8c5a2b', 'Marrón'],
  ['#b91c1c', 'Rojo'],
];

const emptyDraft = () => ({ title: '', subtitle: '', url: '', category: 'personal', accent: SWATCHES[0][0], icon: '' });

const TOUR_SEEN_KEY = 'dir_tour_seen_v1';
const TOUR_STEPS: TourStep[] = [
  { selector: '.dir-daily-route-card', title: 'Ruta de Hoy (15 min)', body: 'Tres pasos cortos. Se marcan solos al practicar en cada app.' },
  { selector: '.dir-active-leg', title: 'Recientes', body: 'Vuelve a lo último que abriste en cualquiera de las apps.' },
  { selector: '.dir-toolbar', title: 'Buscador y filtros', body: 'Pulsa / para buscar un módulo o filtra por app.' },
  { selector: '#dir-open-cloud', title: 'Nube y respaldo', body: 'Opcional: sincroniza entre equipos o descarga un .json. Sin conexión todo sigue guardado aquí.' },
  { selector: '.eco-switch', title: 'Barra del ecosistema', body: 'Cambia de app desde cualquier pantalla.' },
];

/** Claves de otras pestañas y apps que cambian lo que se ve. */
const WATCHED_KEYS = new Set([
  'umbral-theme',
  DAILY_ROUTE_STORAGE_KEY,
  DIRECTORY_STORAGE_KEY,
  SHARED_RECENT_KEY,
  SESSION_KEY,
  'atelier_cloud_sync_v1',
  'atelier_diario_profile_v1',
  'atelier_profile_v2',
  'omni_arena_profile_v1',
  'omni_arena_catalog_meta_v1',
  'unumbral_last_snapshot_v1',
  'atelier_umbral_snapshot_v1',
]);

const root = document.getElementById('app')!;
let editMode = false;
let showAddForm = false;
let showHidden = false;
let searchQuery = '';
let addDraft = emptyDraft();
let modal: HTMLDialogElement | null = null;
let summary: CompanionSummary;
let localData: LocalData = {};
let remoteScopes: Partial<Record<EcosystemScope, { payload: unknown; updated_at: number }>> = {};
let remoteDocsCount: number | null = null;
/** Hasta leer las bases locales y la nube no se fijan los 3 pasos del día. */
let routeReady = false;
let pendingRender = false;
let lastCloudRead = 0;
let syncQueue: Promise<unknown> = Promise.resolve();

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
    metric: () => (cloudLive() ? 'Enlace sincronizado en Supabase' : 'Enlace guardado en este dispositivo'),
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

/** Hay nube conectada y este equipo ya se juntó con ella. */
function cloudLive(): boolean {
  return cloudSync.isConfigured() && !cloudSync.lastError && directoryStore.hasSynced();
}

/** Lo que apunta fuera de este sitio abre aparte, para no sacar al usuario de la app instalada. */
function externalAttrs(href: string): string {
  try {
    return new URL(href, window.location.href).origin === window.location.origin
      ? ''
      : 'target="_blank" rel="noopener noreferrer"';
  } catch {
    return '';
  }
}

function announce(message: string): void {
  liveRegion.textContent = message;
}

/* ==================== PINTADO ==================== */

/** Un repintado de fondo no debe tocar nada mientras hay un diálogo o un formulario abierto. */
function isBusy(): boolean {
  return showAddForm || Boolean(document.querySelector('dialog:modal'));
}

function requestRender(): void {
  if (isBusy()) pendingRender = true;
  else renderApp();
}

function renderEcoSwitch(): string {
  const standalone = window.matchMedia('(display-mode: standalone)').matches;
  const link = (app: EcoAppId, swatch: string, full: string, short: string) => {
    const attrs =
      app === 'directorio'
        ? 'aria-current="page"'
        : `href="${esc(resolveEcoUrl(app, { alwaysTheme: true }))}" ${standalone ? 'target="_blank" rel="noopener"' : ''}`;
    return `<a class="eco-switch-link ${app === 'directorio' ? 'is-current' : ''}" data-eco-app="${app}" ${attrs}>
      <span class="eco-swatch ${swatch}" aria-hidden="true"></span>
      <span class="eco-label-full">${full}</span><span class="eco-label-short">${short}</span>
    </a>`;
  };
  return `<nav class="eco-switch" aria-label="Aplicaciones del ecosistema">
    ${link('directorio', 'is-dir', 'Directorio', 'Directorio')}
    ${link('atelier', 'is-atelier', 'Atelier Diario', 'Atelier')}
    ${link('unumbral', 'is-unu', 'UNUmbral', 'UNUmbral')}
    ${link('arena', 'is-arena', 'OMNI ARENA', 'Arena')}
  </nav>`;
}

function renderDailyRouteCard(): string {
  const plan = buildDailyRoutePlan(summary, { persist: routeReady });
  if (routeReady) recordRoute(plan);
  const progressPct = Math.round((plan.completedCount / plan.steps.length) * 100);
  const allDone = plan.completedCount === plan.steps.length;

  return `
    <section class="dir-card dir-daily-route-card ${allDone ? 'is-complete' : ''}" aria-label="Ruta de Hoy, bloque de 15 minutos">
      ${summary.agenda.length ? `<p class="dir-agenda">${Icons.clock(15)}<span>${esc(summary.agenda.join(' · '))}</span></p>` : ''}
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
            const hint = step.auto
              ? 'Marcado solo: la app registró tu actividad de hoy'
              : step.done
                ? 'Desmarcar paso'
                : 'Marcar paso completado';
            return `
              <article class="dir-route-step ${step.done ? 'is-done' : ''} ${isNext ? 'is-next' : ''}">
                <button type="button" class="dir-route-check" id="dir-route-${step.id}" data-route-toggle="${step.id}"
                  role="checkbox" aria-checked="${step.done}" ${step.auto ? 'aria-disabled="true"' : ''}
                  aria-label="Paso ${step.order}: ${esc(step.title)}" title="${hint}">
                  ${step.done ? Icons.check(15) : `0${step.order}`}
                </button>
                <div class="dir-route-step-body">
                  <h3>${esc(step.title)}</h3>
                  <p>${esc(step.pillar)} · ${step.minutes} min · ${esc(step.subtitle)}</p>
                </div>
                <a class="dir-route-step-action" href="${esc(step.href)}" title="${esc(step.cta)}">
                  <span>${step.done ? 'Listo' : isNext ? 'Iniciar' : 'Abrir'}</span>
                  ${step.done ? '' : Icons.arrowRight(13)}
                </a>
              </article>`;
          })
          .join('')}
      </div>
      ${allDone ? `<div class="dir-route-foot"><span class="dir-route-done-badge">${Icons.check(15)}<span>Listo por hoy</span></span></div>` : ''}
    </section>
  `;
}

function visibleTiles(): DirectoryTileDef[] {
  const dir = directoryStore.get();
  const q = searchQuery.trim().toLowerCase();
  const pinnedLast = (t: DirectoryTileDef) => (dir.pinnedIds.includes(t.id) ? 0 : 1);
  return buildTiles()
    .filter((t) => {
      if (!editMode && !showHidden && dir.hiddenIds.includes(t.id)) return false;
      if (dir.activeCategory !== 'all' && t.category !== dir.activeCategory) return false;
      return !q || `${t.title} ${t.prefix} ${t.metric(summary)} ${DOMAIN_LABELS[t.category]}`.toLowerCase().includes(q);
    })
    .sort((a, b) => pinnedLast(a) - pinnedLast(b));
}

function renderGrid(visible: DirectoryTileDef[]): string {
  const dir = directoryStore.get();
  if (!visible.length) {
    return `<div class="dir-card" style="grid-column:1 / -1;">
      <p class="dir-empty" style="margin:0 0 10px;">${searchQuery ? `Sin coincidencias para "${esc(searchQuery)}".` : 'No hay módulos en esta categoría.'}</p>
      <button type="button" class="dir-btn dir-btn-sm" id="dir-reset-search">Limpiar filtro</button>
    </div>`;
  }
  return visible
    .map((tile) => {
      const id = esc(tile.id);
      const pinned = dir.pinnedIds.includes(tile.id);
      const hidden = dir.hiddenIds.includes(tile.id);
      const ctrl = (attr: string, label: string, icon: string, extra = '') =>
        `<button type="button" class="dir-ctrl-btn ${extra}" id="dir-${attr}-${id}" data-${attr}="${id}" title="${label}" aria-label="${label}: ${esc(tile.title)}">${icon}</button>`;
      return `
        <article class="dir-tile ${pinned ? 'is-pinned' : ''} ${hidden ? 'is-hidden-preview' : ''}" data-domain="${tile.category}"
          ${tile.isCustom ? `data-custom style="--tile-accent:${esc(tile.accent)}"` : ''}>
          <a class="dir-tile-open" href="${esc(tile.href)}" ${tile.isCustom ? `data-custom-id="${id}" ${externalAttrs(tile.href)}` : ''}>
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
              ? `<div class="dir-tile-controls">
                  ${ctrl('pin', 'Fijar arriba', Icons.star(14), pinned ? 'is-active' : '')}
                  ${ctrl('move-up', 'Subir', Icons.arrowUp(14))}
                  ${ctrl('move-down', 'Bajar', Icons.arrowDown(14))}
                  ${ctrl('hide', hidden ? 'Mostrar' : 'Ocultar', hidden ? Icons.eye(14) : Icons.eyeOff(14))}
                  ${tile.isCustom ? ctrl('del-custom', 'Eliminar enlace', Icons.trash(14), 'is-danger') : ''}
                </div>`
              : ''
          }
        </article>`;
    })
    .join('');
}

/** Al buscar solo cambia la cuadrícula: el campo no se toca (tildes y teclado del móvil). */
function updateSearch(): void {
  const visible = visibleTiles();
  root.querySelector('.dir-grid')!.innerHTML = renderGrid(visible);
  root.querySelector<HTMLElement>('#dir-clear-search')!.hidden = !searchQuery;
  root.querySelector<HTMLElement>('.dir-search-kbd')!.hidden = Boolean(searchQuery);
  announce(visible.length === 1 ? '1 módulo' : `${visible.length} módulos`);
}

function renderAddForm(): string {
  if (!showAddForm) return '';
  return `
    <form class="dir-card dir-form" id="dir-add-link-form">
      <div class="dir-card-head">
        <h2>Nuevo acceso</h2>
        <button type="button" class="dir-btn dir-btn-sm" id="dir-cancel-add">Cerrar</button>
      </div>
      <div class="dir-preset-row">
        <span class="dir-preset-label">Plantilla rápida:</span>
        <button type="button" class="dir-preset-chip" id="dir-preset-workout">${Icons.dumbbell(14)}<span>Mi app de ejercicio en casa</span></button>
      </div>
      <div class="dir-custom-form-grid">
        <label><span>Nombre del módulo o enlace</span>
          <input type="text" id="dir-new-title" data-draft="title" required maxlength="60" placeholder="Ej.: Portal UNU" value="${esc(addDraft.title)}" /></label>
        <label><span>Subtítulo</span>
          <input type="text" id="dir-new-sub" data-draft="subtitle" maxlength="60" placeholder="Ej.: Matrícula y notas" value="${esc(addDraft.subtitle)}" /></label>
        <label><span>Dirección</span>
          <input type="url" id="dir-new-url" data-draft="url" required placeholder="Ej.: https://www.unu.edu.pe" value="${esc(addDraft.url)}" />
          <small class="dir-hint">Empieza con https:// o http://</small></label>
        <div class="dir-field">
          <span>Categoría</span>
          ${renderCustomSelect({
            id: 'dir-new-cat',
            value: addDraft.category,
            ariaLabel: 'Categoría',
            options: [
              { value: 'personal', label: 'Mis Accesos' },
              { value: 'universidad', label: 'Universidad' },
              { value: 'atelier', label: 'Atelier Diario' },
              { value: 'entrenamiento', label: 'Entrenamiento' },
            ],
          })}
        </div>
        <fieldset class="dir-swatches">
          <legend>Color del indicador</legend>
          <div>${SWATCHES.map(
            ([value, label]) =>
              `<label title="${label}"><input type="radio" name="dir-new-color" id="dir-color-${value.slice(1)}" data-draft="accent" value="${value}" aria-label="${label}" ${addDraft.accent === value ? 'checked' : ''} /><span style="--sw:${value}"></span></label>`
          ).join('')}</div>
          <small class="dir-hint">Toca un color para elegirlo.</small>
        </fieldset>
      </div>
      <p class="dir-status-msg" role="alert" hidden></p>
      <div class="dir-form-actions">
        <button type="submit" class="dir-btn dir-btn-primary">${Icons.check(15)}<span>Guardar en Directorio</span></button>
      </div>
    </form>`;
}

function cloudPill(): { full: string; short: string } {
  if (!cloudSync.isConfigured()) return { full: 'Conectar nube', short: 'Nube' };
  if (cloudSync.lastError) return { full: 'Modo local', short: 'Local' };
  if (!directoryStore.hasSynced()) return { full: 'Nube sin sincronizar', short: 'Pendiente' };
  return { full: `Nube · ${cloudSync.getConfig().spaceCode}`, short: 'Nube' };
}

function updatePill(): void {
  const pill = root.querySelector<HTMLElement>('#dir-open-cloud');
  if (!pill) return;
  const label = cloudPill();
  pill.querySelector('.dir-label-full')!.textContent = label.full;
  pill.querySelector('.dir-label-short')!.textContent = label.short;
  pill.title = cloudSync.lastError || 'Nube y respaldo';
  pill.classList.toggle('is-live', cloudLive());
  pill.classList.toggle('is-err', Boolean(cloudSync.lastError));
}

function renderApp(): void {
  pendingRender = false;
  const theme = directoryStore.getTheme();
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'night' ? '#0F1311' : '#FAFBF8');

  // El repintado no debe llevarse el foco ni el cursor.
  const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLInputElement) : null;
  const caret = focused?.id === 'dir-search' || focused?.type === 'text' ? focused.selectionStart : null;

  const dir = directoryStore.get();
  const configured = cloudSync.isConfigured();
  summary = buildCompanionSummary(remoteScopes, remoteDocsCount, localData);
  const tiles = buildTiles();
  const atelierCount = tiles.filter((t) => t.category === 'atelier').length;
  const tabs: { id: DirectoryCategory; label: string }[] = [
    { id: 'all', label: `Todos (${tiles.length})` },
    { id: 'atelier', label: `Atelier (${atelierCount})` },
    { id: 'universidad', label: 'Universidad' },
    { id: 'entrenamiento', label: 'Arena & NeuroLab' },
    { id: 'personal', label: 'Mis Accesos' },
  ];
  const todayLabel = new Intl.DateTimeFormat('es-PE', { weekday: 'long', day: 'numeric', month: 'short' }).format(new Date());
  const emptyOrigin = `<div class="dir-origin-note">
    <p>Sin datos de esta app en este equipo. Ábrela o conecta la nube.</p>
    ${!configured ? `<button type="button" class="dir-btn dir-btn-sm" data-open-cloud>Configurar Nube</button>` : ''}
  </div>`;
  const toNight = theme === 'day';
  const pill = cloudPill();
  const hiddenCount = dir.hiddenIds.length;
  const stat = (label: string, value: string | number) =>
    `<div class="dir-stat-box"><span>${label}</span><strong>${esc(String(value))}</strong></div>`;

  root.innerHTML = `
    <div class="dir-shell">
      <button type="button" class="skip-link" id="dir-skip">Saltar al contenido</button>
      ${renderEcoSwitch()}
      <header class="dir-topbar">
        <div class="dir-topbar-main">
          <div class="dir-brand">
            <span class="dir-start-mark" aria-hidden="true"><span class="dir-start-tri"></span></span>
            <div class="dir-brand-copy">
              <span class="dir-brand-name">${esc(dir.ecosystemTitle)}</span>
              <span class="dir-brand-sub">${esc(dir.ecosystemSubtitle)}</span>
            </div>
          </div>

          <div class="dir-topbar-actions">
            <button type="button" class="dir-cloud-pill ${cloudLive() ? 'is-live' : ''} ${cloudSync.lastError ? 'is-err' : ''}" id="dir-open-cloud" title="${esc(cloudSync.lastError || 'Nube y respaldo')}">
              ${Icons.cloud(14)}
              <span class="dir-label-full">${esc(pill.full)}</span><span class="dir-label-short">${pill.short}</span>
            </button>
            <button type="button" class="dir-btn dir-btn-sm dir-theme-btn" id="dir-theme-toggle" title="${toNight ? 'Cambiar a modo noche' : 'Cambiar a modo día'}">
              ${toNight ? Icons.moon(15) : Icons.sun(15)}
              <span>${toNight ? 'Noche' : 'Día'}</span>
            </button>
            <button type="button" class="dir-profile-chip" id="dir-open-profile" title="Editar perfil">
              <span class="dir-avatar">${esc(dir.userInitials)}</span>
              <span class="dir-profile-meta"><strong>${esc(dir.userName)}</strong></span>
              ${Icons.chevronDown(13)}
            </button>
            <a class="dir-sos-btn" href="${esc(resolveEcosystemAppUrl('atelier', 'calm?sos=1'))}" title="Abrir contención inmediata SOS Pánico">
              ${Icons.heartPulse(14)}<span>SOS Calma</span>
            </a>
            <button type="button" class="dir-btn dir-btn-sm dir-help-btn" id="dir-tour-btn" title="Guía paso a paso" aria-label="Guía paso a paso">?</button>
          </div>
        </div>
      </header>

      <main class="dir-main" id="dir-main" tabindex="-1">
        <aside class="dir-course-col" aria-label="Curso activo de hoy">
          <div class="dir-course-header">
            <h1>Curso de Hoy</h1>
            <span class="dir-course-pill">${esc(todayLabel)}</span>
          </div>

          ${renderDailyRouteCard()}

          <section class="dir-active-leg" aria-label="Recientes del ecosistema">
            <div class="dir-leg-head">
              <h2>Recientes del ecosistema</h2>
              ${summary.atelierResume ? `<span class="dir-leg-time">${esc(summary.atelierResume.timeLabel)}</span>` : ''}
            </div>
            ${
              summary.atelierResume
                ? `<div class="dir-cockpit-resume">
                    <strong>${esc(summary.atelierResume.label)}</strong>
                    <p>${esc(summary.atelierResume.detail)}</p>
                    <div><a class="dir-btn dir-btn-primary dir-btn-sm" href="${esc(summary.atelierResume.href)}">Retomar sesión ${Icons.arrowRight(14)}</a></div>
                  </div>`
                : ''
            }
            ${
              summary.sharedRecent.length > 0
                ? `<ul class="dir-recent-list">${summary.sharedRecent
                    .map((r) => {
                      const { href, eco } = localizeHref(r.href);
                      return `<li><a class="dir-recent-item" href="${esc(href)}" ${eco ? '' : externalAttrs(href)}>
                        <span aria-hidden="true">${APP_ICON[r.app](16)}</span>
                        <span class="dir-recent-copy"><strong>${esc(r.title)}</strong>${r.subtitle ? `<small>${esc(r.subtitle)}</small>` : ''}</span>
                        <small>${esc(r.timeLabel)}</small>
                      </a></li>`;
                    })
                    .join('')}</ul>`
                : summary.atelierResume
                  ? ''
                  : '<p class="dir-empty">Aún no hay actividad. Lo que abras en cualquier app aparecerá aquí.</p>'
            }
          </section>

          <article class="dir-card">
            <div class="dir-card-head"><h2>Pendientes y a medias (${summary.pendingItems.length})</h2></div>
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
                  (t) =>
                    `<button type="button" class="dir-tab ${dir.activeCategory === t.id ? 'is-active' : ''}" id="dir-cat-${t.id}" data-cat="${t.id}" role="tab" aria-selected="${dir.activeCategory === t.id}">${t.label}</button>`
                )
                .join('')}
            </div>
            <div class="dir-toolbar-right">
              <div class="dir-search-wrap">
                <input type="search" id="dir-search" class="dir-search-input" value="${esc(searchQuery)}" placeholder="Ej.: dibujo" aria-label="Buscar módulo o acceso" />
                <button type="button" class="dir-search-clear" id="dir-clear-search" aria-label="Limpiar búsqueda" ${searchQuery ? '' : 'hidden'}>${Icons.closeX(13)}</button>
                <span class="dir-search-kbd" aria-hidden="true" ${searchQuery ? 'hidden' : ''}>/</span>
              </div>
              <button type="button" class="dir-btn dir-btn-sm" id="dir-toggle-add" aria-expanded="${showAddForm}">${Icons.plus(14)}<span>Nuevo acceso</span></button>
              <button type="button" class="dir-btn dir-btn-sm ${editMode ? 'dir-btn-primary' : ''}" id="dir-toggle-edit">
                ${Icons.sliders(14)}<span>${editMode ? 'Listo' : 'Personalizar'}</span>
              </button>
            </div>
          </div>

          ${renderAddForm()}

          ${
            editMode && hiddenCount > 0
              ? `<div class="dir-card dir-form-actions" style="justify-content:space-between;align-items:center;">
                  <span class="dir-empty" style="margin:0;">Hay ${hiddenCount} ${hiddenCount === 1 ? 'módulo oculto' : 'módulos ocultos'}.</span>
                  <button type="button" class="dir-btn dir-btn-sm" id="dir-toggle-hidden">${showHidden ? 'Ocultar lista' : 'Mostrar ocultos'}</button>
                </div>`
              : ''
          }

          <section class="dir-grid" aria-label="Módulos del ecosistema">${renderGrid(visibleTiles())}</section>

          <section class="dir-overview-grid" aria-label="Resumen por aplicación">
            <div class="dir-card">
              <div class="dir-card-head">
                <h2>Pulso de Atelier Diario</h2>
                <a class="dir-btn dir-btn-sm" href="${esc(resolveEcosystemAppUrl('atelier', 'studio'))}">Abrir Cuaderno</a>
              </div>
              ${
                summary.atelierHasData
                  ? `<div class="dir-stat-grid">
                      ${stat('Hábitos hoy', `${summary.atelierTodayDone}/${summary.atelierTotalModules}`)}
                      ${stat('Racha', `${summary.atelierStreak} ${summary.atelierStreak === 1 ? 'día' : 'días'}`)}
                      ${stat('Documentos', summary.docsCount)}
                    </div>`
                  : emptyOrigin
              }
            </div>
            <div class="dir-card">
              <div class="dir-card-head">
                <h2>UNUmbral y OMNI ARENA</h2>
                <a class="dir-btn dir-btn-sm" href="${esc(resolveEcosystemAppUrl('unumbral'))}">Ir a UNUmbral</a>
              </div>
              ${
                summary.unumbralHasData || summary.arenaHasData
                  ? `<div class="dir-stat-grid">
                      ${stat('Cursos UNU', summary.unumbralHasData ? summary.unumbralCourses : '--')}
                      ${stat('Tareas pend.', summary.unumbralHasData ? summary.unumbralPendingTasks : '--')}
                      ${stat('Rango Arena', summary.arenaHasData ? `${summary.arenaRank} (${summary.arenaOverall})` : '--')}
                      ${stat('NeuroScore', summary.arenaNeuroScore ?? '--')}
                    </div>`
                  : emptyOrigin
              }
            </div>
          </section>
        </section>
      </main>
    </div>
  `;

  bindCustomControls(root);
  if (focused?.id) {
    const next = root.querySelector<HTMLInputElement>(`#${CSS.escape(focused.id)}`);
    next?.focus({ preventScroll: true });
    if (next && caret !== null) next.setSelectionRange(caret, caret);
  }
  // El recorrido guiado recoloca su anillo con este aviso.
  if (document.getElementById('eco-spotlight-tour')) window.dispatchEvent(new Event('resize'));
}

/* ==================== MODALES (fuera de #app: repintar no los toca) ==================== */

function sessionState(): string {
  if (!cloudSync.isConfigured()) return 'none';
  return getSession(cloudSync.getConfig().supabaseUrl)?.email ?? 'login';
}

function sessionHtml(state: string): string {
  if (state === 'none') return '';
  if (state !== 'login') {
    return `<p class="dir-empty">Sesión iniciada como <strong>${esc(state)}</strong></p>
      <div class="dir-form-actions"><button type="button" class="dir-btn dir-btn-sm" id="dir-logout">Cerrar sesión</button></div>`;
  }
  return `<form class="dir-form" id="dir-login-form">
    <label><span>Correo de tu usuario en Supabase</span>
      <input type="email" name="email" required autocomplete="username" placeholder="Ej.: tu@correo.com" /></label>
    <label><span>Contraseña</span>
      <input type="password" name="password" required autocomplete="current-password" placeholder="Ej.: la clave que creaste en Supabase" /></label>
    <div class="dir-form-actions"><button type="submit" class="dir-btn dir-btn-sm">Iniciar sesión</button></div>
  </form>`;
}

/** Solo cambia si cambió la sesión, para no borrar lo que se está escribiendo. */
function refreshCloudSession(): void {
  const box = modal?.querySelector<HTMLElement>('#dir-cloud-session');
  if (!box) return;
  const state = sessionState();
  if (box.dataset.state === state) return;
  box.dataset.state = state;
  box.innerHTML = sessionHtml(state);
}

function diagnostics(): string {
  return [
    `Directorio ${__APP_VERSION__} · compilado ${__BUILD_DATE__}`,
    navigator.userAgent,
    ...readErrors().map((e) => `${e.at} ${e.message}`),
  ].join('\n');
}

function cloudModalHtml(): string {
  const cfg = cloudSync.getConfig();
  const state = sessionState();
  const errors = readErrors().reverse();
  const tab = (id: string, label: string, active = false) =>
    `<button type="button" class="dir-tab ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-cloud-tab="${id}">${label}</button>`;
  return `
    <div class="dir-modal-head">
      <h2 id="dir-modal-title">Nube y respaldo</h2>
      <button type="button" class="dir-close-btn" data-close-modal aria-label="Cerrar">${Icons.closeX(16)}</button>
    </div>
    <div class="dir-filter-tabs" role="tablist">
      ${tab('conn', 'Conexión', true)}${tab('backup', 'Respaldo')}${tab('sql', 'SQL')}${tab('diag', 'Diagnóstico')}
    </div>
    <div class="dir-modal-body">
      <div data-cloud-panel="conn">
        <form class="dir-form" id="dir-cloud-form" data-guard>
          <label><span>Supabase Project URL</span>
            <input type="url" id="dir-sb-url" value="${esc(cfg.supabaseUrl)}" placeholder="Ej.: https://abcdefghijklmno.supabase.co" /></label>
          <div class="dir-field"><label for="dir-sb-key">Supabase Anon Key</label>
            <div class="dir-secret">
              <input type="password" id="dir-sb-key" autocomplete="off" value="${esc(cfg.supabaseAnonKey)}" placeholder="Ej.: eyJhbGciOiJIUzI1NiIs…" />
              <button type="button" class="dir-btn dir-btn-sm" id="dir-sb-reveal" aria-pressed="false">Ver</button>
            </div></div>
          <label><span>Código de espacio</span>
            <input type="text" id="dir-sb-space" value="${esc(cfg.spaceCode)}" placeholder="Ej.: mi-espacio-2026" minlength="3" />
            <small class="dir-hint">Mínimo 3 caracteres, el mismo en todos tus equipos.</small></label>
          <label class="dir-inline-check">
            <input type="checkbox" id="dir-sb-auto" ${cfg.autoSync ? 'checked' : ''} />
            <span>Guardar automáticamente cada cambio</span>
          </label>
          <div class="dir-form-actions">
            <button type="button" class="dir-btn dir-btn-sm" id="dir-sb-copy-token">${Icons.link(14)}<span>Copiar llave rápida</span></button>
            <button type="button" class="dir-btn dir-btn-sm" id="dir-sb-paste-token">Pegar llave rápida</button>
          </div>
        </form>
        <div class="dir-cloud-session" id="dir-cloud-session" data-state="${esc(state)}">${sessionHtml(state)}</div>
      </div>
      <div data-cloud-panel="backup" hidden>
        <p class="dir-empty">El .json guarda el Directorio y los datos de las apps en este navegador. Al importar se restaura solo el Directorio.</p>
        <input type="file" id="dir-import-all" accept=".json,application/json" hidden />
      </div>
      <div data-cloud-panel="sql" hidden>
        <p class="dir-empty">Crea tu usuario en Supabase (Authentication → Users), pega el script en SQL Editor y pulsa Run. Luego inicia sesión en la pestaña Conexión: solo ese usuario podrá leer o escribir.</p>
      </div>
      <div data-cloud-panel="diag" hidden>
        <p class="dir-empty">Versión ${esc(__APP_VERSION__)} · compilada el ${esc(__BUILD_DATE__)}</p>
        ${
          errors.length
            ? `<ul class="dir-error-list">${errors.map((e) => `<li><time>${esc(new Date(e.at).toLocaleString('es-PE'))}</time> ${esc(e.message)}</li>`).join('')}</ul>`
            : '<p class="dir-empty">Sin errores registrados en este equipo.</p>'
        }
      </div>
    </div>
    <p class="dir-status-msg" role="status" hidden></p>
    <div class="dir-modal-foot" data-cloud-foot="conn">
      <button type="submit" form="dir-cloud-form" class="dir-btn dir-btn-primary">${Icons.cloud(15)}<span>Guardar y conectar</span></button>
      <button type="button" class="dir-btn" id="dir-sb-sync-now">${Icons.refresh(15)}<span>Sincronizar ahora</span></button>
    </div>
    <div class="dir-modal-foot" data-cloud-foot="backup" hidden>
      <button type="button" class="dir-btn dir-btn-primary" id="dir-export-all">${Icons.download(14)}<span>Exportar .json</span></button>
      <button type="button" class="dir-btn" id="dir-import-btn">${Icons.upload(14)}<span>Importar .json</span></button>
      <button type="button" class="dir-btn" id="dir-restore-backup" ${directoryStore.getBackup() ? '' : 'hidden'}>Deshacer última sustitución</button>
    </div>
    <div class="dir-modal-foot" data-cloud-foot="sql" hidden>
      <button type="button" class="dir-btn dir-btn-primary" id="dir-copy-sql">Copiar SQL completo</button>
      <button type="button" class="dir-btn" id="dir-download-sql">${Icons.download(14)}<span>Descargar .sql</span></button>
    </div>
    <div class="dir-modal-foot" data-cloud-foot="diag" hidden>
      <button type="button" class="dir-btn dir-btn-primary" id="dir-copy-diag">Copiar diagnóstico</button>
    </div>
  `;
}

function profileModalHtml(): string {
  const dir = directoryStore.get();
  const theme = directoryStore.getTheme();
  const themeBtn = (id: 'day' | 'night', label: string) =>
    `<button type="button" class="dir-tab ${theme === id ? 'is-active' : ''}" data-set-theme="${id}" aria-pressed="${theme === id}">${label}</button>`;
  return `
    <div class="dir-modal-head">
      <h2 id="dir-modal-title">Perfil</h2>
      <button type="button" class="dir-close-btn" data-close-modal aria-label="Cerrar">${Icons.closeX(16)}</button>
    </div>
    <form class="dir-form dir-modal-body" id="dir-profile-form" data-guard>
      <div class="dir-profile-preview">
        <span class="dir-avatar" id="dir-prof-avatar">${esc(dir.userInitials)}</span>
        <label><span>Nombre visible</span>
          <input type="text" id="dir-prof-name" value="${esc(dir.userName)}" placeholder="Ej.: Ana Torres" required maxlength="60" /></label>
      </div>
      <div class="dir-filter-tabs" role="group" aria-label="Tema">${themeBtn('day', 'Día')}${themeBtn('night', 'Noche')}</div>
    </form>
    <div class="dir-modal-foot">
      <button type="submit" form="dir-profile-form" class="dir-btn dir-btn-primary">${Icons.check(15)}<span>Guardar cambios</span></button>
      <button type="button" class="dir-btn" data-open-cloud>Abrir Nube</button>
      <button type="button" class="dir-btn" id="dir-reset-layout">Restaurar orden</button>
    </div>
  `;
}

function setCloudStatus(message: string): void {
  const el = modal?.querySelector<HTMLElement>('.dir-status-msg');
  if (!el) return announce(message);
  el.textContent = message;
  el.hidden = !message;
}

function openModal(kind: 'cloud' | 'profile'): void {
  closeSpotlightTour();
  modal?.remove();
  const dlg = document.createElement('dialog');
  modal = dlg;
  dlg.id = 'dir-modal';
  dlg.className = 'dir-modal is-entering';
  dlg.dataset.kind = kind;
  dlg.setAttribute('aria-labelledby', 'dir-modal-title');
  dlg.innerHTML = kind === 'cloud' ? cloudModalHtml() : profileModalHtml();
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    void requestCloseModal();
  });
  // El navegador puede cerrar con un segundo Escape sin preguntar.
  dlg.addEventListener('close', () => {
    if (modal === dlg) destroyModal();
  });
  dlg.addEventListener('click', onModalClick);
  dlg.addEventListener('submit', (e) => void onModalSubmit(e));
  dlg.addEventListener('input', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.id === 'dir-prof-name') dlg.querySelector('#dir-prof-avatar')!.textContent = computeInitials(input.value);
  });
  dlg.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.id === 'dir-import-all' ? input.files?.[0] : undefined;
    if (!file) return;
    void importBackup(file).finally(() => (input.value = ''));
  });
  document.body.append(dlg);
  dlg.showModal();
}

function destroyModal(): void {
  const dlg = modal;
  if (!dlg) return;
  modal = null;
  if (dlg.open) dlg.close();
  dlg.remove();
  if (pendingRender) requestRender();
  root.querySelector<HTMLElement>(dlg.dataset.kind === 'cloud' ? '#dir-open-cloud' : '#dir-open-profile')?.focus();
}

function hasUnsavedChanges(): boolean {
  return [...(modal?.querySelectorAll<HTMLInputElement>('[data-guard] input') ?? [])].some((el) =>
    el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue
  );
}

const discard = () => confirmAction('Descartar cambios', ['Lo que escribiste no se ha guardado.'], 'Descartar');

async function requestCloseModal(): Promise<boolean> {
  if (hasUnsavedChanges() && !(await discard())) return false;
  destroyModal();
  return true;
}

function onModalClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;
  if (target === modal) return void requestCloseModal();
  const el = target.closest<HTMLElement>('button');
  if (!el || !modal) return;

  if (el.hasAttribute('data-close-modal')) return void requestCloseModal();
  if (el.hasAttribute('data-open-cloud')) {
    return void requestCloseModal().then((closed) => closed && openModal('cloud'));
  }
  if (el.dataset.setTheme) {
    directoryStore.setTheme(el.dataset.setTheme as 'day' | 'night');
    renderApp();
    modal.querySelectorAll<HTMLElement>('[data-set-theme]').forEach((t) => {
      t.classList.toggle('is-active', t === el);
      t.setAttribute('aria-pressed', String(t === el));
    });
    return;
  }
  if (el.dataset.cloudTab) {
    const tab = el.dataset.cloudTab;
    modal.querySelectorAll<HTMLElement>('[data-cloud-panel]').forEach((p) => (p.hidden = p.dataset.cloudPanel !== tab));
    modal.querySelectorAll<HTMLElement>('[data-cloud-foot]').forEach((p) => (p.hidden = p.dataset.cloudFoot !== tab));
    modal.querySelectorAll<HTMLElement>('[data-cloud-tab]').forEach((t) => {
      t.classList.toggle('is-active', t === el);
      t.setAttribute('aria-selected', String(t === el));
    });
    return;
  }

  switch (el.id) {
    case 'dir-sb-reveal': {
      const input = modal.querySelector<HTMLInputElement>('#dir-sb-key')!;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      el.textContent = show ? 'Ocultar' : 'Ver';
      el.setAttribute('aria-pressed', String(show));
      break;
    }
    case 'dir-sb-copy-token':
      void copyText(cloudSync.exportConfigToken(), 'Llave rápida copiada.', 'Copia la llave rápida');
      break;
    case 'dir-sb-paste-token':
      void pasteToken();
      break;
    case 'dir-copy-sql':
      void copyText(SUPABASE_SETUP_SQL, 'SQL copiado al portapapeles.', 'Copia el SQL');
      break;
    case 'dir-download-sql':
      downloadFile('supabase_setup.sql', SUPABASE_SETUP_SQL, 'text/plain');
      break;
    case 'dir-copy-diag':
      void copyText(diagnostics(), 'Diagnóstico copiado.', 'Copia el diagnóstico');
      break;
    case 'dir-logout':
      void logout();
      break;
    case 'dir-sb-sync-now':
      void syncNow();
      break;
    case 'dir-export-all':
      void exportAll();
      break;
    case 'dir-import-btn':
      modal.querySelector<HTMLInputElement>('#dir-import-all')!.click();
      break;
    case 'dir-restore-backup':
      void restoreBackup();
      break;
    case 'dir-reset-layout':
      void resetLayout();
      break;
  }
}

async function onModalSubmit(e: SubmitEvent): Promise<void> {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const value = (id: string) => form.querySelector<HTMLInputElement>(id)!.value;

  if (form.id === 'dir-profile-form') {
    directoryStore.updateIdentity({ userName: value('#dir-prof-name') });
    destroyModal();
  } else if (form.id === 'dir-cloud-form') {
    const auto = form.querySelector<HTMLInputElement>('#dir-sb-auto')!;
    cloudSync.saveConfig({
      supabaseUrl: value('#dir-sb-url'),
      supabaseAnonKey: value('#dir-sb-key'),
      spaceCode: value('#dir-sb-space'),
      autoSync: auto.checked,
    });
    markSaved(form);
    setCloudStatus('Probando conexión con Supabase…');
    const res = await cloudSync.testConnection();
    refreshCloudSession();
    setCloudStatus(res.message);
    if (res.ok) setCloudStatus(await sync({ push: true }));
    renderApp();
  } else if (form.id === 'dir-login-form') {
    const data = new FormData(form);
    setCloudStatus('Iniciando sesión…');
    const res = await signIn(cloudSync.getConfig(), String(data.get('email')), String(data.get('password')));
    // Con la contraseña mala no se toca el formulario: se perdería lo escrito.
    if (!res.ok) return setCloudStatus(res.message);
    refreshCloudSession();
    setCloudStatus(`${res.message} Sincronizando…`);
    setCloudStatus(await sync({ push: true }));
    renderApp();
  }
}

/** Lo escrito pasa a ser lo guardado: cerrar ya no avisa. */
function markSaved(form: HTMLFormElement): void {
  form.querySelectorAll('input').forEach((el) => {
    el.defaultValue = el.value;
    el.defaultChecked = el.checked;
  });
}

/* ==================== ACCIONES ==================== */

function downloadFile(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

async function copyText(text: string, done: string, fallbackTitle: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    setCloudStatus(done);
  } catch {
    await ask({
      title: fallbackTitle,
      body: ['El navegador no dejó copiar solo: selecciona el texto y cópialo.'],
      field: { label: 'Texto', placeholder: 'Ej.: texto para copiar', value: text, readOnly: true },
      actions: [{ id: 'ok', label: 'Listo', primary: true }],
    });
  }
}

async function pasteToken(): Promise<void> {
  const { action, value } = await ask({
    title: 'Pegar llave rápida',
    body: ['Pega la llave que copiaste en otro equipo.'],
    field: { label: 'Llave rápida (JSON)', placeholder: 'Ej.: {"supabaseUrl":"https://abcdefghijklmno.supabase.co", …}' },
    actions: [
      { id: 'cancel', label: 'Cancelar' },
      { id: 'ok', label: 'Usar llave', primary: true },
    ],
  });
  if (action !== 'ok' || !value.trim()) return;
  if (!cloudSync.importConfigToken(value)) return setCloudStatus('Llave inválida: revisa que esté completa.');
  openModal('cloud');
  setCloudStatus('Llave importada. Sincronizando…');
  setCloudStatus(await sync({}));
  refreshCloudSession();
  renderApp();
}

async function logout(): Promise<void> {
  const ok = await confirmAction(
    'Cerrar sesión',
    ['Dejará de sincronizar hasta que vuelvas a entrar, también en tus otras apps web de este navegador.'],
    'Cerrar sesión'
  );
  if (!ok) return;
  signOut(cloudSync.getConfig());
  refreshCloudSession();
  setCloudStatus('Sesión cerrada.');
}

async function syncNow(): Promise<void> {
  if (!cloudSync.isConfigured()) return setCloudStatus('Primero completa URL, Anon Key y código en Conexión.');
  setCloudStatus('Sincronizando…');
  setCloudStatus(await sync({ push: true }));
  refreshCloudSession();
  renderApp();
}

async function exportAll(): Promise<void> {
  const remoteDocs = await cloudSync.pullAllRawDocuments();
  const payload = {
    exportedAt: new Date().toISOString(),
    source: 'directorio-ecosistema',
    directory_config: directoryStore.get(),
    remote_scopes: remoteScopes,
    atelier_documents: remoteDocs,
    local: {
      atelier_profile: localStorage.getItem('atelier_diario_profile_v1') || localStorage.getItem('atelier_profile_v2'),
      arena_profile: localStorage.getItem('omni_arena_profile_v1'),
      unumbral_snapshot:
        localStorage.getItem('unumbral_last_snapshot_v1') || localStorage.getItem('atelier_umbral_snapshot_v1'),
    },
  };
  downloadFile(
    `ecosistema-respaldo-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(payload, null, 2),
    'application/json'
  );
  setCloudStatus('Archivo .json descargado.');
}

async function replaceWith(config: Partial<DirectoryConfig>, done: string): Promise<void> {
  if (!directoryStore.replaceConfig(config)) {
    return setCloudStatus('No se pudo guardar la copia de seguridad (almacenamiento lleno): no se cambió nada.');
  }
  const pushed = cloudSync.getConfig().autoSync && (await directoryStore.pushNow(true));
  setCloudStatus(`${done} ${pushed ? 'en este equipo y en la nube.' : 'en este equipo.'}`);
  const undo = modal?.querySelector<HTMLElement>('#dir-restore-backup');
  if (undo) undo.hidden = false;
}

async function importBackup(file: File): Promise<void> {
  let parsed: { directory_config?: unknown } | null;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return setCloudStatus('Ese archivo no es un .json válido: no se cambió nada.');
  }
  const incoming = parsed?.directory_config;
  if (!isDirectoryConfig(incoming)) {
    return setCloudStatus('Ese archivo no trae la configuración del Directorio: no se cambió nada.');
  }
  const ok = await confirmAction(
    'Reemplazar el Directorio',
    [
      ...previewReplace(directoryStore.get(), incoming),
      'Antes se guarda una copia para poder deshacer.',
      ...(cloudLive() && cloudSync.getConfig().autoSync ? ['El cambio también se subirá a la nube.'] : []),
    ],
    'Reemplazar'
  );
  if (ok) await replaceWith(incoming, 'Configuración importada');
}

async function restoreBackup(): Promise<void> {
  const copy = directoryStore.getBackup();
  if (!copy) return setCloudStatus('No hay una copia anterior.');
  const ok = await confirmAction(
    'Deshacer última sustitución',
    previewReplace(directoryStore.get(), copy),
    'Restaurar copia'
  );
  if (ok) await replaceWith(copy, 'Copia anterior restaurada');
}

async function resetLayout(): Promise<void> {
  const ok = await confirmAction('Restaurar orden', ['Vuelve al orden original y quita tus fijados y ocultos.'], 'Restaurar');
  if (!ok) return;
  directoryStore.resetLayout();
  destroyModal();
}

/* ==================== SINCRONIZACIÓN ==================== */

async function pushRecents(remote: unknown): Promise<void> {
  const merged = mergeSharedRecents(readSharedRecents(), remote);
  writeSharedRecents(merged);
  if (merged.length && cloudSync.getConfig().autoSync && JSON.stringify(merged) !== JSON.stringify(remote)) {
    await cloudSync.pushScope('shared_recent', merged);
  }
}

/** Descarga antes de subir: otro equipo pudo añadir recientes. */
async function shareRecents(): Promise<void> {
  if (!cloudSync.isConfigured() || !cloudSync.getConfig().autoSync) return;
  const row = (await cloudSync.pullAllScopes()).shared_recent;
  if (!cloudSync.lastError) await pushRecents(row?.payload);
}

async function askCloudChoice(remote: Partial<DirectoryConfig>): Promise<'cloud' | 'merge' | null> {
  const { action } = await ask({
    title: 'La nube ya tiene un Directorio distinto',
    body: [
      'Si usas la nube, pasaría esto en este equipo:',
      ...previewReplace(directoryStore.get(), remote),
      '«Unir ambos» junta accesos, fijados y ocultos y sube el resultado. «Usar la nube» reemplaza lo de aquí y deja una copia para deshacer.',
    ],
    actions: [
      { id: 'later', label: 'Ahora no' },
      { id: 'merge', label: 'Unir ambos', primary: true },
      { id: 'cloud', label: 'Usar la nube', danger: true },
    ],
  });
  return action === 'cloud' || action === 'merge' ? action : null;
}

async function runSync(push: boolean, interactive: boolean): Promise<string> {
  if (!cloudSync.isConfigured()) return '';
  lastCloudRead = Date.now();
  const [scopes, docs] = await Promise.all([cloudSync.pullAllScopes(), cloudSync.pullDocsCount()]);
  if (cloudSync.lastError) return cloudSync.lastError;
  remoteScopes = scopes;
  if (docs !== null) remoteDocsCount = docs;
  await pushRecents(scopes.shared_recent?.payload);

  const row = scopes.directory_config;
  const remote = row?.payload as Partial<DirectoryConfig> | undefined;
  let choice: 'cloud' | 'merge' | null = null;
  if (directoryStore.needsCloudChoice(remote)) {
    choice = interactive ? await askCloudChoice(remote!) : null;
    if (!choice) {
      requestRender();
      return 'Sin sincronizar: elige qué conservar con «Sincronizar ahora».';
    }
  }
  if (remote) {
    directoryStore.applyRemote(remote, { rowUpdatedAt: row!.updated_at, force: choice === 'cloud', union: choice === 'merge' });
    // Sigue pendiente = no hubo sitio para la copia y no se aplicó.
    if (choice === 'cloud' && directoryStore.needsCloudChoice(remote)) {
      return 'No se pudo guardar la copia de seguridad: no se cambió nada.';
    }
  }
  directoryStore.markSynced();
  const failed = (push || choice === 'merge') && !(await directoryStore.pushNow());
  requestRender();
  return failed ? cloudSync.lastError || 'No se pudo subir a la nube.' : 'Directorio sincronizado.';
}

/** Una sincronización a la vez. `interactive: false` nunca abre diálogos. */
function sync({ push = false, interactive = true }): Promise<string> {
  const run = syncQueue.then(() => runSync(push, interactive));
  syncQueue = run.catch((err) => logError(err));
  return run;
}

async function loadLocal(): Promise<void> {
  try {
    const [docs, umbral] = await Promise.all([countNotebooks(), readUmbralDb()]);
    localData = { docs, umbral };
  } catch (err) {
    logError(err);
  }
}

async function refreshOnReturn(): Promise<void> {
  if (document.hidden) return;
  document.documentElement.setAttribute('data-theme', directoryStore.getTheme());
  await loadLocal();
  requestRender();
  if (!isBusy() && Date.now() - lastCloudRead > 60_000) await sync({ interactive: false });
}

/* ==================== EVENTOS DE LA PÁGINA ==================== */

async function closeAddForm(): Promise<void> {
  if ((addDraft.title || addDraft.subtitle || addDraft.url) && !(await discard())) return;
  showAddForm = false;
  addDraft = emptyDraft();
  renderApp();
  root.querySelector<HTMLElement>('#dir-toggle-add')?.focus();
}

async function deleteLink(id: string): Promise<void> {
  const link = directoryStore.get().customLinks.find((c) => c.id === id);
  if (!link) return;
  const where = cloudLive() ? ' en todos tus equipos' : '';
  if (await confirmAction('Eliminar acceso', [`«${link.title}» se quitará del Directorio${where}.`], 'Eliminar')) {
    directoryStore.removeCustomLink(id);
  }
}

root.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('button, a');
  if (!el) return;
  const d = el.dataset;

  if (d.customId) {
    const link = directoryStore.get().customLinks.find((c) => c.id === d.customId);
    if (!link) return;
    recordSharedRecent({ app: 'directorio', id: link.id, title: link.title, subtitle: link.subtitle, href: link.url, updatedAt: Date.now() });
    void shareRecents();
  } else if (d.cat) directoryStore.setCategory(d.cat as DirectoryCategory);
  else if (d.pin) directoryStore.togglePin(d.pin);
  else if (d.hide) directoryStore.toggleHidden(d.hide);
  else if (d.moveUp) directoryStore.moveItem(d.moveUp, -1);
  else if (d.moveDown) directoryStore.moveItem(d.moveDown, 1);
  else if (d.delCustom) void deleteLink(d.delCustom);
  else if (d.routeToggle) {
    if (el.getAttribute('aria-disabled') === 'true') return;
    toggleDailyRouteStep(d.routeToggle as DailyRouteStepId);
    renderApp();
  } else if (el.hasAttribute('data-open-cloud') || el.id === 'dir-open-cloud') openModal('cloud');
  else if (el.id === 'dir-open-profile') openModal('profile');
  else if (el.id === 'dir-skip') {
    const main = root.querySelector<HTMLElement>('#dir-main')!;
    main.focus();
    main.scrollIntoView();
  } else if (el.id === 'dir-theme-toggle') {
    directoryStore.setTheme(directoryStore.getTheme() === 'day' ? 'night' : 'day');
    renderApp();
  } else if (el.id === 'dir-tour-btn') {
    startSpotlightTour(TOUR_STEPS, root, () => root.querySelector<HTMLElement>('#dir-tour-btn')?.focus());
  } else if (el.id === 'dir-toggle-edit') {
    editMode = !editMode;
    renderApp();
  } else if (el.id === 'dir-toggle-hidden') {
    showHidden = !showHidden;
    renderApp();
  } else if (el.id === 'dir-toggle-add' && !showAddForm) {
    showAddForm = true;
    renderApp();
    root.querySelector<HTMLElement>('#dir-new-title')?.focus();
  } else if (el.id === 'dir-toggle-add' || el.id === 'dir-cancel-add') void closeAddForm();
  else if (el.id === 'dir-clear-search') {
    const input = root.querySelector<HTMLInputElement>('#dir-search')!;
    input.value = searchQuery = '';
    updateSearch();
    input.focus();
  } else if (el.id === 'dir-reset-search') {
    searchQuery = '';
    directoryStore.setCategory('all');
  } else if (el.id === 'dir-preset-workout') {
    addDraft = { ...addDraft, title: 'Ejercicio en casa', subtitle: 'Rutina externa sin máquinas', category: 'personal', accent: '#4d6b4a', icon: 'dumbbell' };
    renderApp();
    root.querySelector<HTMLElement>('#dir-new-url')?.focus();
  }
});

/** Guarda lo escrito en «Nuevo acceso» para que ningún repintado lo borre. */
function onDraftInput(e: Event): void {
  const input = e.target as HTMLInputElement;
  const key = input.id === 'dir-new-cat' ? 'category' : (input.dataset.draft as keyof typeof addDraft | undefined);
  if (key) addDraft[key] = input.value;
}

root.addEventListener('change', onDraftInput);
root.addEventListener('input', (e) => {
  const input = e.target as HTMLInputElement;
  if (input.id !== 'dir-search') return onDraftInput(e);
  searchQuery = input.value;
  updateSearch();
});

root.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  if (form.id !== 'dir-add-link-form') return;
  const { title, subtitle, url, category, accent, icon } = addDraft;
  const iconKey =
    icon === 'dumbbell' || /ejercicio|entreno|rutina|workout/i.test(`${title} ${subtitle}`)
      ? 'dumbbell'
      : category === 'universidad'
        ? 'graduation'
        : category === 'entrenamiento'
          ? 'gamepad'
          : 'link';
  const fail = (message: string) => {
    const el = form.querySelector<HTMLElement>('.dir-status-msg')!;
    el.textContent = message;
    el.hidden = false;
  };
  if (!title.trim()) return fail('Escribe un nombre.');
  showAddForm = false;
  const link = directoryStore.addCustomLink({
    title,
    subtitle,
    url,
    category: category as Exclude<DirectoryCategory, 'all'>,
    accent,
    iconKey,
  });
  if (!link) {
    showAddForm = true;
    return fail('Usa una dirección que empiece con https:// o http://');
  }
  addDraft = emptyDraft();
  renderApp();
  announce('Acceso guardado.');
});

window.addEventListener('keydown', (e) => {
  const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
  const isTyping = activeTag === 'input' || activeTag === 'textarea';
  const wantsSearch = (e.key === '/' && !isTyping) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k');
  if (wantsSearch && !document.querySelector('dialog:modal')) {
    e.preventDefault();
    root.querySelector<HTMLInputElement>('#dir-search')?.focus();
  }
});

/* ==================== ARRANQUE ==================== */

captureErrors();

const liveRegion = document.createElement('p');
liveRegion.className = 'sr-only';
liveRegion.setAttribute('aria-live', 'polite');
document.body.append(liveRegion);

// Con el selector abierto, repintar lo dejaría apuntando a un campo que ya no existe.
directoryStore.subscribe(() => {
  if (document.querySelector('.dir-picker:modal')) pendingRender = true;
  else renderApp();
});
// Al cerrarse cualquier diálogo se hace el repintado que quedó pendiente.
document.addEventListener('close', () => void (pendingRender && requestRender()), true);
let lastLoggedError = '';
cloudSync.onStatusChange(() => {
  if (cloudSync.lastError && cloudSync.lastError !== lastLoggedError) logError(cloudSync.lastError);
  lastLoggedError = cloudSync.lastError;
  updatePill();
});

window.addEventListener('storage', (e) => {
  if (!e.key || !WATCHED_KEYS.has(e.key)) return;
  if (e.key === DIRECTORY_STORAGE_KEY) directoryStore.reload();
  if (e.key === 'umbral-theme') document.documentElement.setAttribute('data-theme', directoryStore.getTheme());
  if (e.key === SESSION_KEY || e.key === 'atelier_cloud_sync_v1') refreshCloudSession();
  requestRender();
});
document.addEventListener('visibilitychange', () => void refreshOnReturn());
// Al volver con «atrás» el navegador restaura la página vieja: se relee el tema elegido en otra app.
window.addEventListener('pageshow', (e) => {
  if (e.persisted) requestRender();
});

directoryStore.applyIncomingEcoTheme();
renderApp();
void Promise.allSettled([loadLocal().then(requestRender), sync({})]).then(() => {
  routeReady = true;
  requestRender();
});

try {
  if (!localStorage.getItem(TOUR_SEEN_KEY)) {
    localStorage.setItem(TOUR_SEEN_KEY, '1');
    startSpotlightTour(TOUR_STEPS, root);
  }
} catch {
  // Sin almacenamiento no se abre solo; queda el botón "?".
}

/** Aviso de versión nueva: se activa solo cuando el usuario lo pide, sin cortar lo que hace. */
function offerUpdate(worker: ServiceWorker): void {
  if (document.querySelector('.dir-update')) return;
  const box = document.createElement('div');
  box.className = 'dir-update';
  box.setAttribute('role', 'status');
  box.innerHTML = '<span>Hay una versión nueva.</span><button type="button" class="dir-btn dir-btn-sm dir-btn-primary">Actualizar</button>';
  box.querySelector('button')!.addEventListener('click', () => {
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    worker.postMessage({ type: 'activate' });
  });
  document.body.append(box);
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        const check = () => {
          if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
        };
        check();
        reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', check));
      })
      .catch((err) => logError(err));
  });
}
