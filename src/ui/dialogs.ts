// Diálogo propio para confirmar, elegir o pegar texto: sustituye a confirm()/prompt()/alert().
import { Icons } from '../icons.ts';
import { closeSpotlightTour } from './SpotlightTour.ts';

export interface AskOptions {
  title: string;
  /** Párrafos en texto plano. */
  body: string[];
  actions: { id: string; label: string; primary?: boolean; danger?: boolean }[];
  field?: { label: string; placeholder: string; value?: string; readOnly?: boolean };
}

/** Devuelve la acción elegida (null = Escape, × o clic fuera) y lo escrito. */
export function ask(opts: AskOptions): Promise<{ action: string | null; value: string }> {
  // El recorrido deja la app en `inert`, y un modal dejaría al recorrido sin poder cerrarse.
  closeSpotlightTour();
  const dlg = document.createElement('dialog');
  dlg.className = 'dir-modal dir-ask';
  dlg.innerHTML = `
    <div class="dir-modal-head">
      <h2 id="dir-ask-title"></h2>
      <button type="button" class="dir-close-btn" data-ask="" aria-label="Cerrar">${Icons.closeX(16)}</button>
    </div>
    <div class="dir-modal-body dir-form">
      ${opts.field ? '<label><span></span><textarea rows="4"></textarea></label>' : ''}
    </div>
    <div class="dir-modal-foot"></div>`;
  dlg.setAttribute('aria-labelledby', 'dir-ask-title');
  dlg.querySelector('h2')!.textContent = opts.title;

  const body = dlg.querySelector('.dir-modal-body')!;
  body.prepend(
    ...opts.body.map((text) => {
      const p = document.createElement('p');
      p.textContent = text;
      return p;
    })
  );
  const input = dlg.querySelector('textarea');
  if (input && opts.field) {
    input.previousElementSibling!.textContent = opts.field.label;
    input.placeholder = opts.field.placeholder;
    input.value = opts.field.value ?? '';
    input.readOnly = Boolean(opts.field.readOnly);
  }
  const foot = dlg.querySelector('.dir-modal-foot')!;
  opts.actions.forEach((a) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `dir-btn ${a.primary ? 'dir-btn-primary' : ''} ${a.danger ? 'dir-btn-danger' : ''}`;
    btn.dataset.ask = a.id;
    btn.textContent = a.label;
    foot.append(btn);
  });

  return new Promise((resolve) => {
    let action: string | null = null;
    dlg.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-ask]');
      if (!btn && e.target !== dlg) return;
      action = btn?.dataset.ask || null;
      dlg.close();
    });
    dlg.addEventListener('close', () => {
      const value = input?.value ?? '';
      dlg.remove();
      resolve({ action, value });
    });
    document.body.append(dlg);
    dlg.showModal();
    // El foco empieza en lo seguro: el campo, o el primer botón (Cancelar).
    (input ?? foot.querySelector<HTMLButtonElement>('button'))?.focus();
    if (input?.readOnly) input.select();
  });
}

export async function confirmAction(title: string, body: string[], label: string, danger = true): Promise<boolean> {
  const { action } = await ask({
    title,
    body,
    actions: [
      { id: 'cancel', label: 'Cancelar' },
      { id: 'ok', label, danger, primary: !danger },
    ],
  });
  return action === 'ok';
}
