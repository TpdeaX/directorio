// Regresiones de la auditoría integral (DIR-01..21, TRA-01/08/25/29).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildCompanionSummary,
  buildDailyRoutePlan,
  defaultDirectoryConfig,
  directoryStore,
  isDirectoryConfig,
  localizeHref,
  normalizeConfig,
  previewReplace,
  recordRoute,
} from '../src/state/DirectoryStore.ts';
import { portableUrl, safeUrl } from '../src/services/safeUrl.ts';
import { mergeSharedRecents } from '../src/services/SharedRecent.ts';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
  },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: new URL('http://localhost:5178/'),
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
  },
});

/** Navegador limpio, con la configuración guardada que se pida. */
function fresh(saved: Record<string, unknown> = {}) {
  storage.clear();
  for (const [key, value] of Object.entries(saved)) storage.set(key, JSON.stringify(value));
  directoryStore.reload();
}

const NOW = new Date(2026, 10, 24, 14, 0); // martes
const DAY = '2026-11-24';
const link = (id: string, url = 'https://example.test/') => ({
  id,
  title: id,
  subtitle: '',
  url,
  category: 'personal' as const,
  accent: '#335c7d',
  iconKey: 'link' as const,
});

test('TRA-01: solo pasan http(s) y rutas relativas', () => {
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:x', 'data:text/html,x', 'vbscript:x', 'file:///c', 'www.sin-esquema.com']) {
    assert.equal(safeUrl(bad), '', bad);
  }
  for (const ok of ['https://a.test', 'http://a.test', '/omni-arena/', './x', '../x', '#x', '?a=1']) assert.equal(safeUrl(ok), ok);

  const cfg = normalizeConfig({
    customLinks: [link('malo', 'javascript:alert(1)'), link('bueno')],
    companionUrls: { atelier: 'data:text/html,x', unumbral: 'https://u.test', arena: 'javascript:1' },
  });
  assert.deepEqual(cfg.customLinks.map((c) => c.id), ['bueno']);
  assert.deepEqual(cfg.companionUrls, { atelier: '', unumbral: 'https://u.test', arena: '' });

  fresh();
  assert.equal(directoryStore.addCustomLink(link('x', 'javascript:alert(1)')), null);
});

test('TRA-29: los recientes nunca guardan localhost', () => {
  assert.equal(portableUrl('http://localhost:5176/?eco_theme=dark#calm'), '/atelier-diario/#calm');
  assert.equal(portableUrl('http://192.168.1.5:5175/'), '/omni-arena/');
  assert.equal(portableUrl('http://localhost:9999/x'), '');
  const [entry] = mergeSharedRecents(
    [{ app: 'atelier', id: 'r', title: 'r', subtitle: '', href: 'http://localhost:5176/#reader', updatedAt: 1 }],
    []
  );
  assert.equal(entry.href, '/atelier-diario/#reader');
  fresh();
  assert.deepEqual(localizeHref(entry.href), { href: 'http://localhost:5176/?eco_theme=light#reader', eco: true });
  assert.deepEqual(localizeHref('https://fuera.test/'), { href: 'https://fuera.test/', eco: false });
});

test('DIR-02: lee el dailyPlan de Arena y el hábito read de Atelier', () => {
  const arena = (day: string, completed: boolean[]) => ({
    neuro: { dailyPlan: { day, steps: completed.map((c) => ({ completed: c })) } },
    updatedAt: 1,
  });
  const done = (profile: unknown) => {
    fresh({ omni_arena_profile_v1: profile });
    return buildCompanionSummary(undefined, null, { now: NOW }).arenaNeuroDailyDone;
  };
  assert.equal(done(arena(DAY, [true, true])), true);
  assert.equal(done(arena(DAY, [true, false])), false);
  assert.equal(done(arena('2026-11-23', [true, true])), false);

  fresh({ atelier_diario_profile_v1: { lastActiveDay: DAY, todayHabits: { read: true, vitality: true }, updatedAt: 1 } });
  const plan = buildDailyRoutePlan(buildCompanionSummary(undefined, null, { now: NOW }), { hour: 14, day: DAY });
  assert.ok(plan.steps[2].href.includes('#mindset'), 'con lectura hecha no vuelve a proponer Biblioteca');
});

test('DIR-03/05: el paso 3 queda fijo y los pasos se marcan solos hasta «Listo por hoy»', () => {
  fresh();
  const summary = buildCompanionSummary(undefined, null, { now: NOW });
  const before = buildDailyRoutePlan(summary, { hour: 14, day: DAY });
  assert.match(before.steps[2].title, /Postura Pro/);
  assert.equal(before.completedCount, 0);

  summary.atelierTodayHabits = { vitality: true };
  const after = buildDailyRoutePlan(summary, { hour: 14, day: DAY });
  assert.match(after.steps[2].title, /Postura Pro/);
  assert.deepEqual([after.steps[2].done, after.steps[2].auto], [true, true]);

  summary.atelierTodayHabits = { vitality: true, compass: true };
  summary.arenaNeuroDailyDone = true;
  const all = buildDailyRoutePlan(summary, { hour: 14, day: DAY });
  assert.equal(all.completedCount, 3);
  assert.equal(all.nextStep, null);

  // Queda en el historial aunque luego el perfil ya no lo diga.
  recordRoute(all);
  summary.atelierTodayHabits = {};
  summary.arenaNeuroDailyDone = false;
  assert.equal(buildDailyRoutePlan(summary, { hour: 14, day: DAY }).completedCount, 3);
});

test('DIR-03: borradores con dominio >= 70 no están pendientes y la racha vieja caduca', () => {
  const pending = (mastery: number) => {
    fresh({
      atelier_diario_profile_v1: {
        updatedAt: 1,
        progress: {
          drawing: { savedDrafts: { 'lesson:casa': [1] }, mastery: { casa: mastery } },
          calligraphy: { savedStrokes: { a: [1] }, mastery: { a: mastery } },
        },
      },
    });
    return buildCompanionSummary(undefined, null, { now: NOW }).pendingItems.map((p) => p.title);
  };
  assert.deepEqual(pending(95), []);
  assert.equal(pending(40).length, 2);

  const streak = (lastActiveDay: string) => {
    fresh({ atelier_diario_profile_v1: { lastActiveDay, dailyStreak: 5, updatedAt: 1 } });
    return buildCompanionSummary(undefined, null, { now: NOW }).atelierStreak;
  };
  assert.equal(streak(DAY), 5);
  assert.equal(streak('2026-11-23'), 5);
  assert.equal(streak('2026-11-22'), 0);
});

test('DIR-06: con la copia de la nube hay clases de hoy, próxima tarea y hueco libre', () => {
  fresh();
  const clase = (id: string, ciclo: string, inicio: string, fin: string) => ({
    id,
    curso_id: 'a',
    ciclo_id: ciclo,
    dia_semana: 'MARTES',
    hora_inicio: inicio,
    hora_fin: fin,
  });
  const data = {
    ciclos: [{ id: 'c1', estado: 'activo', fecha_inicio: '2026-08-17', fecha_fin: '2026-12-20' }],
    cursos: [{ id: 'a', nombre: 'Cálculo' }],
    clases: [clase('k1', 'c1', '16:00', '18:00'), clase('k2', 'c1', '10:00', '11:00'), clase('k0', 'viejo', '08:00', '09:00')],
    tareas: [{ titulo: 'Informe', fecha_limite: '2026-11-25' }],
  };
  const remote = { unumbral_backup: { updated_at: NOW.getTime(), payload: { data } } };
  const summary = buildCompanionSummary(remote, null, { now: NOW });
  assert.equal(summary.unumbralTodayClasses, 2);
  assert.deepEqual(summary.agenda, ['Cálculo a las 16:00', 'Informe vence mañana', '2 h libres ahora']);
  // 8 de diciembre: feriado y también martes.
  assert.equal(buildCompanionSummary(remote, null, { now: new Date(2026, 11, 8, 14, 0) }).unumbralTodayClasses, 0);
});

test('DIR-11: applyRemote usa la fecha de la fila, une accesos y respeta los borrados', () => {
  const local = { ...defaultDirectoryConfig(), updatedAt: 1000, pinnedIds: ['mod-studio'], customLinks: [link('local'), link('borrado')] };
  fresh({ atelier_directory_config_v1: local });
  const remote = { customLinks: [link('nube')], pinnedIds: ['app-arena'], deletedLinkIds: ['borrado'], updatedAt: 500 };

  assert.equal(directoryStore.needsCloudChoice(remote), true);
  assert.equal(directoryStore.applyRemote(remote, { rowUpdatedAt: 5000 }), true);
  const merged = directoryStore.get();
  assert.equal(merged.updatedAt, 5000);
  assert.deepEqual(merged.pinnedIds, ['app-arena']);
  assert.deepEqual(merged.customLinks.map((c) => c.id).sort(), ['local', 'nube']);

  directoryStore.markSynced();
  assert.equal(directoryStore.needsCloudChoice({ pinnedIds: [] }), false);
});

test('DIR-11: «Unir ambos» junta fijados y «Usar la nube» deja copia para deshacer', () => {
  const local = { ...defaultDirectoryConfig(), updatedAt: 9000, pinnedIds: ['mod-studio'] };
  fresh({ atelier_directory_config_v1: local });
  directoryStore.applyRemote({ pinnedIds: ['app-arena'], updatedAt: 10 }, { union: true });
  assert.deepEqual(directoryStore.get().pinnedIds.sort(), ['app-arena', 'mod-studio']);
  assert.ok(directoryStore.get().updatedAt > 9000, 'lo unido debe ganar en los demás equipos');

  directoryStore.applyRemote({ pinnedIds: ['mod-reader'], updatedAt: 20 }, { force: true });
  assert.deepEqual(directoryStore.get().pinnedIds, ['mod-reader']);
  assert.deepEqual(directoryStore.getBackup()?.pinnedIds.sort(), ['app-arena', 'mod-studio']);
});

test('DIR-01: importar valida, muestra qué cambia y se puede deshacer', () => {
  for (const bad of [undefined, null, 'x', [], {}, { userName: 'solo nombre' }]) assert.equal(isDirectoryConfig(bad), false);
  fresh({ atelier_directory_config_v1: { ...defaultDirectoryConfig(), updatedAt: 1, customLinks: [link('mio')] } });
  const incoming = { customLinks: [link('otro'), link('malo', 'javascript:1')] };
  const lines = previewReplace(directoryStore.get(), incoming).join('\n');
  assert.match(lines, /Se quitan: mio/);
  assert.match(lines, /Se agregan: otro/);
  assert.match(lines, /1 acceso descartado/);

  assert.equal(directoryStore.replaceConfig(incoming), true);
  assert.deepEqual(directoryStore.get().deletedLinkIds, ['mio']);
  assert.equal(directoryStore.replaceConfig(directoryStore.getBackup()!), true);
  assert.deepEqual(directoryStore.get().customLinks.map((c) => c.title), ['mio']);
});

test('TRA-25 y reglas: perfil neutro, sin diálogos nativos y PWA con id propio', () => {
  assert.equal(defaultDirectoryConfig().userName, 'Mi perfil');
  assert.equal(normalizeConfig({ userName: 'Ana Torres' }).userName, 'Ana Torres');
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.doesNotMatch(read('../src/main.ts'), /\b(confirm|prompt|alert)\(/);
  const manifest = JSON.parse(read('../public/manifest.json'));
  assert.equal(manifest.id, '/directorio/');
  assert.deepEqual([...new Set(manifest.icons.map((i: { purpose: string }) => i.purpose))].sort(), ['any', 'maskable']);
});
