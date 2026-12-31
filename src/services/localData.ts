// Datos que solo viven en este navegador: IndexedDB de las apps hermanas y el registro de errores.
import type { UmbralData } from '../state/agenda.ts';

/** Abre una base ya existente. Nunca la crea: una base vacía rompería la instalación de su app. */
function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(name);
      req.onupgradeneeded = () => req.transaction?.abort();
      req.onsuccess = () => resolve(req.result);
      req.onerror = (e) => {
        e.preventDefault();
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

function request<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

/** Cuadernos guardados por Atelier en este equipo. null = no hay base. */
export async function countNotebooks(): Promise<number | null> {
  const db = await openExisting('AtelierStudioDB');
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains('notebooks')) return null;
    return await request(db.transaction('notebooks').objectStore('notebooks').count());
  } finally {
    db.close();
  }
}

/** Tablas de UNUmbral en este equipo, para la línea de clase y tarea. */
export async function readUmbralDb(): Promise<UmbralData | null> {
  const db = await openExisting('UmbralDB');
  if (!db) return null;
  try {
    const data: Record<string, unknown[]> = {};
    for (const table of ['cursos', 'clases', 'tareas', 'ciclos', 'excepciones']) {
      if (!db.objectStoreNames.contains(table)) continue;
      data[table] = (await request(db.transaction(table).objectStore(table).getAll())) ?? [];
    }
    return data.clases?.length || data.tareas?.length ? (data as UmbralData) : null;
  } finally {
    db.close();
  }
}

const ERROR_KEY = 'dir_error_log_v1';

export interface LoggedError {
  at: string;
  message: string;
}

export function readErrors(): LoggedError[] {
  try {
    const list = JSON.parse(localStorage.getItem(ERROR_KEY) ?? '[]') as LoggedError[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function logError(message: unknown): void {
  // Sin parámetros de URL: pueden llevar claves o datos personales.
  const clean = String(message).replace(/(https?:\/\/[^\s?#]+)[?#][^\s)]*/g, '$1').slice(0, 300);
  try {
    localStorage.setItem(ERROR_KEY, JSON.stringify([...readErrors(), { at: new Date().toISOString(), message: clean }].slice(-50)));
  } catch {
    // Sin almacenamiento no hay registro.
  }
}

export function captureErrors(): void {
  window.addEventListener('error', (e) => logError(`${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => logError(e.reason?.stack ?? e.reason));
}
