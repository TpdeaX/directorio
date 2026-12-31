// Recorrido guiado: dos popover="manual" (anillo + tarjeta) en top-layer y la app en inert.
export interface TourStep {
  selector: string;
  title: string;
  body: string;
}

/** Índice del siguiente paso cuyo elemento existe, o -1 si no queda ninguno en esa dirección. */
export function findStep(
  steps: TourStep[],
  from: number,
  dir: 1 | -1,
  exists: (selector: string) => boolean
): number {
  for (let i = from; i >= 0 && i < steps.length; i += dir) {
    if (exists(steps[i].selector)) return i;
  }
  return -1;
}

let closeActive: (() => void) | null = null;

export function closeSpotlightTour(): void {
  closeActive?.();
}

export function startSpotlightTour(steps: TourStep[], app: HTMLElement, onClose?: () => void): void {
  closeActive?.();
  const exists = (s: string) => Boolean(document.querySelector<HTMLElement>(s)?.getClientRects().length);
  let index = findStep(steps, 0, 1, exists);
  if (index < 0) return;

  const ring = document.createElement('div');
  ring.className = 'eco-tour-ring';
  ring.popover = 'manual';
  const card = document.createElement('dialog');
  card.id = 'eco-spotlight-tour';
  card.popover = 'manual';
  card.setAttribute('aria-labelledby', 'eco-tour-title');
  document.body.append(ring, card);
  app.inert = true;
  ring.showPopover();
  card.showPopover();

  const place = () => {
    const el = document.querySelector<HTMLElement>(steps[index].selector);
    if (!el) return;
    const r = el.getBoundingClientRect();
    Object.assign(ring.style, {
      top: `${r.top - 6}px`,
      left: `${r.left - 6}px`,
      width: `${r.width + 12}px`,
      height: `${r.height + 12}px`,
    });
    // La tarjeta va al lado opuesto del elemento para no taparlo.
    card.classList.toggle('is-top', r.top + r.height / 2 > window.innerHeight / 2);
  };

  const render = () => {
    const step = steps[index];
    const prev = findStep(steps, index - 1, -1, exists);
    const next = findStep(steps, index + 1, 1, exists);
    card.innerHTML = `
      <p class="eco-tour-pos">Paso ${index + 1} de ${steps.length}</p>
      <h2 id="eco-tour-title"></h2>
      <p class="eco-tour-body"></p>
      <div class="eco-tour-actions">
        <button type="button" class="dir-btn dir-btn-sm" data-tour="close">Omitir</button>
        <button type="button" class="dir-btn dir-btn-sm" data-tour="prev" ${prev < 0 ? 'disabled' : ''}>Anterior</button>
        <button type="button" class="dir-btn dir-btn-sm dir-btn-primary" data-tour="next">${next < 0 ? 'Finalizar' : 'Siguiente'}</button>
      </div>`;
    card.querySelector('h2')!.textContent = step.title;
    card.querySelector('.eco-tour-body')!.textContent = step.body;
    document.querySelector(step.selector)?.scrollIntoView({ block: 'nearest' });
    place();
    card.querySelector<HTMLButtonElement>('[data-tour="next"]')!.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  };

  const close = () => {
    closeActive = null;
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    window.removeEventListener('keydown', onKey, true);
    ring.remove();
    card.remove();
    app.inert = false;
    onClose?.();
  };

  card.addEventListener('click', (e) => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-tour]')?.dataset.tour;
    if (action === 'close') return close();
    if (!action) return;
    const dir = action === 'next' ? 1 : -1;
    const target = findStep(steps, index + dir, dir, exists);
    if (target < 0) return close();
    index = target;
    render();
  });
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  window.addEventListener('keydown', onKey, true);
  closeActive = close;
  render();
}
