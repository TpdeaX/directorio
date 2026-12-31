// Línea operativa del día a partir de los datos de UNUmbral: próxima clase, próxima tarea y hueco libre.
export interface UmbralData {
  cursos?: { id?: string; nombre?: string }[];
  clases?: {
    id?: string;
    curso_id?: string;
    ciclo_id?: string;
    materia?: string;
    dia_semana?: string;
    hora_inicio?: string;
    hora_fin?: string;
  }[];
  tareas?: { titulo?: string; fecha_limite?: string; completada?: boolean; estado?: string }[];
  ciclos?: { id?: string; estado?: string; fecha_inicio?: string; fecha_fin?: string; fecha_creacion?: string }[];
  excepciones?: { fecha?: string; tipo?: string; clase_id?: string; curso_id?: string }[];
}

export interface Agenda {
  todayClasses: number;
  nextClass: string;
  nextTask: string;
  freeNow: string;
}

const DAY_KEYS = ['DOMINGO', 'LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'];
const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
// Mismo calendario que UNUmbral (lib/feriadosPeru.js).
const HOLIDAYS = '01-01 05-01 06-07 06-29 07-23 07-28 07-29 08-06 08-30 10-08 11-01 12-08 12-09 12-25'.split(' ');

export function dayStamp(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Domingo de Pascua (Meeus/Jones/Butcher). */
function easter(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return new Date(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
}

export function isHoliday(date: Date, exceptions: UmbralData['excepciones'] = []): boolean {
  const stamp = dayStamp(date);
  const own = exceptions.filter((e) => e?.fecha === stamp);
  if (own.some((e) => e.tipo === 'clase_excepcional')) return false;
  if (own.some((e) => e.tipo === 'feriado')) return true;
  const sunday = easter(date.getFullYear());
  return HOLIDAYS.includes(stamp.slice(5)) || [-3, -2].some((n) => dayStamp(addDays(sunday, n)) === stamp);
}

function activeCycle(data: UmbralData) {
  const all = data.ciclos ?? [];
  const active = all
    .filter((c) => c?.estado === 'activo')
    .sort((a, b) => String(b.fecha_creacion ?? '').localeCompare(String(a.fecha_creacion ?? '')));
  return active.find((c) => c.id !== 'ciclo-inicial') ?? active[0] ?? all[0];
}

function minutes(hhmm: string | undefined): number {
  const m = String(hhmm ?? '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return -1;
  let h = Number(m[1]);
  if (m[3]?.toUpperCase() === 'PM' && h < 12) h += 12;
  if (m[3]?.toUpperCase() === 'AM' && h === 12) h = 0;
  return h * 60 + Number(m[2]);
}

export function classesOn(data: UmbralData, date: Date) {
  const cycle = activeCycle(data);
  const stamp = dayStamp(date);
  if (cycle?.fecha_inicio) {
    const [y, m, d] = cycle.fecha_inicio.split('-').map(Number);
    // Sin fecha de fin, UNUmbral asume 17 semanas.
    const end = cycle.fecha_fin || dayStamp(addDays(new Date(y, m - 1, d), 17 * 7 - 1));
    if (stamp < cycle.fecha_inicio || stamp > end) return [];
  }
  const exceptions = data.excepciones ?? [];
  if (isHoliday(date, exceptions)) return [];
  const all = data.clases ?? [];
  const ofCycle = cycle && all.some((c) => c.ciclo_id === cycle.id);
  return all
    .filter(
      (c) =>
        c?.dia_semana === DAY_KEYS[date.getDay()] &&
        (!ofCycle || !c.ciclo_id || c.ciclo_id === cycle.id) &&
        !exceptions.some(
          (e) =>
            e?.fecha === stamp &&
            e.tipo === 'cancelada' &&
            (e.clase_id ? e.clase_id === c.id : e.curso_id === c.curso_id)
        )
    )
    .map((c) => ({
      name: data.cursos?.find((x) => x.id === c.curso_id)?.nombre || c.materia || 'Clase',
      start: minutes(c.hora_inicio),
      end: minutes(c.hora_fin),
      startLabel: String(c.hora_inicio ?? ''),
      endLabel: String(c.hora_fin ?? ''),
    }))
    .filter((c) => c.start >= 0)
    .sort((a, b) => a.start - b.start);
}

function duration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function nextTaskLine(data: UmbralData, now: Date): string {
  const today = dayStamp(now);
  const open = (data.tareas ?? [])
    .filter((t) => t && t.completada !== true && t.estado !== 'completed' && /^\d{4}-\d{2}-\d{2}/.test(t.fecha_limite ?? ''))
    .sort((a, b) => String(a.fecha_limite).localeCompare(String(b.fecha_limite)));
  // La próxima por vencer; si todas pasaron, la más reciente vencida.
  const task = open.find((t) => String(t.fecha_limite).slice(0, 10) >= today) ?? open[open.length - 1];
  if (!task) return '';
  const [y, m, d] = String(task.fecha_limite).slice(0, 10).split('-').map(Number);
  const diff = Math.round((new Date(y, m - 1, d).getTime() - addDays(now, 0).getTime()) / 86_400_000);
  const when =
    diff === 0 ? 'vence hoy' : diff === 1 ? 'vence mañana' : diff > 1 ? `vence en ${diff} días` : diff === -1 ? 'venció ayer' : `venció hace ${-diff} días`;
  return `${task.titulo || 'Tarea'} ${when}`;
}

export function buildAgenda(data: UmbralData, now = new Date()): Agenda {
  const today = classesOn(data, now);
  const clock = now.getHours() * 60 + now.getMinutes();
  const current = today.find((c) => c.start <= clock && clock < c.end);
  const upcoming = today.find((c) => c.start > clock);
  let nextClass = '';
  let freeNow = '';
  if (current) {
    nextClass = `${current.name} en curso hasta las ${current.endLabel}`;
  } else if (upcoming) {
    nextClass = `${upcoming.name} a las ${upcoming.startLabel}`;
    const gap = upcoming.start - clock;
    // Antes de la primera clase no es un «hueco»: solo entre clases.
    if (gap >= 15 && today.some((c) => c.end >= 0 && c.end <= clock)) freeNow = `${duration(gap)} libres ahora`;
  } else {
    for (let n = 1; n <= 7 && !nextClass; n++) {
      const date = addDays(now, n);
      const first = classesOn(data, date)[0];
      if (first) nextClass = `${first.name} ${n === 1 ? 'mañana' : `el ${DAY_NAMES[date.getDay()]}`} a las ${first.startLabel}`;
    }
  }
  return { todayClasses: today.length, nextClass, nextTask: nextTaskLine(data, now), freeNow };
}
