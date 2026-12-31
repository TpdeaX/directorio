// Los enlaces pueden venir de la nube o de un .json: solo http(s) o rutas relativas, nunca javascript:/data:/vbscript:.
const ALLOWED = /^(https?:\/\/|\.{0,2}\/|#|\?)/i;

export function safeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const url = raw.trim();
  return ALLOWED.test(url) ? url : '';
}

/** Puertos de desarrollo de las 4 apps y su ruta publicada. */
const LOCAL_PORT_PATH: Record<string, string> = {
  '5175': '/omni-arena/',
  '5176': '/atelier-diario/',
  '5177': '/UNUmbral/',
  '5178': '/directorio/',
};

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Forma publicable de un enlace: `http://localhost:5176/#x` pasa a `/atelier-diario/#x`.
 * Devuelve '' si no es seguro o si es un servidor local ajeno al ecosistema (no sirve en otro equipo).
 */
export function portableUrl(raw: unknown): string {
  const url = safeUrl(raw);
  if (!/^https?:/i.test(url)) return url;
  try {
    const u = new URL(url);
    if (!LOCAL_HOST.test(u.hostname)) return url;
    const base = LOCAL_PORT_PATH[u.port];
    if (!base) return '';
    u.searchParams.delete('eco_theme');
    return `${base}${u.pathname.slice(1)}${u.search}${u.hash}`;
  } catch {
    return '';
  }
}
