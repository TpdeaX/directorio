// Combobox universal: popover anclado en top-layer (escritorio) y bottom-sheet (<640px).
// Mismo patrón que omni-life/src/ui/CustomControls.ts.
import { Icons } from '../icons.ts';

export interface CustomSelectOptions {
  id: string;
  value: string;
  options: { value: string; label: string }[];
  ariaLabel: string;
}

const PICKER_ID = 'dir-universal-picker-dialog';

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderCustomSelect(opts: CustomSelectOptions): string {
  const active = opts.options.find((o) => o.value === opts.value) ?? opts.options[0];
  return `
    <div class="dir-cselect" data-cselect="${esc(opts.id)}" data-options="${esc(JSON.stringify(opts.options))}">
      <input type="hidden" id="${esc(opts.id)}" value="${esc(active.value)}" />
      <button type="button" class="dir-cselect-trigger" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(opts.ariaLabel)}">
        <span class="dir-cselect-label">${esc(active.label)}</span>
        ${Icons.chevronDown(14)}
      </button>
    </div>
  `;
}

export function setCustomSelectValue(root: ParentNode, id: string, value: string): void {
  const wrap = root.querySelector<HTMLElement>(`[data-cselect="${id}"]`);
  if (!wrap) return;
  const options = JSON.parse(wrap.dataset.options ?? '[]') as CustomSelectOptions['options'];
  const chosen = options.find((o) => o.value === value);
  if (!chosen) return;
  wrap.querySelector('input')!.value = value;
  wrap.querySelector('.dir-cselect-label')!.textContent = chosen.label;
}

function openPicker(wrap: HTMLElement, trigger: HTMLButtonElement): void {
  const options = JSON.parse(wrap.dataset.options ?? '[]') as CustomSelectOptions['options'];
  const hidden = wrap.querySelector('input')!;
  const title = trigger.getAttribute('aria-label') ?? 'Elegir opción';

  document.getElementById(PICKER_ID)?.remove();
  const dlg = document.createElement('dialog');
  dlg.id = PICKER_ID;
  dlg.className = 'dir-picker';
  dlg.setAttribute('aria-label', title);
  dlg.innerHTML = `
    <div class="dir-picker-head">
      <strong>${esc(title)}</strong>
      <button type="button" class="dir-close-btn" data-picker-close aria-label="Cerrar">${Icons.closeX(16)}</button>
    </div>
    <div role="listbox" aria-label="${esc(title)}">
      ${options
        .map(
          (o) => `<button type="button" role="option" class="dir-picker-opt" aria-selected="${o.value === hidden.value}" data-val="${esc(o.value)}">
            <span>${esc(o.label)}</span>${o.value === hidden.value ? Icons.check(15) : ''}
          </button>`
        )
        .join('')}
    </div>`;
  document.body.appendChild(dlg);

  dlg.addEventListener('close', () => {
    trigger.setAttribute('aria-expanded', 'false');
    dlg.remove();
    trigger.focus();
  });
  dlg.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target === dlg || target.closest('[data-picker-close]')) return dlg.close();
    const opt = target.closest<HTMLElement>('[data-val]');
    if (!opt) return;
    setCustomSelectValue(wrap.parentElement!, wrap.dataset.cselect!, opt.dataset.val!);
    dlg.close();
    hidden.dispatchEvent(new Event('change', { bubbles: true }));
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...dlg.querySelectorAll<HTMLButtonElement>('[data-val]')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  });

  trigger.setAttribute('aria-expanded', 'true');
  dlg.showModal();

  if (window.innerWidth >= 640) {
    const rect = trigger.getBoundingClientRect();
    const width = Math.max(240, rect.width);
    const above = window.innerHeight - rect.bottom < dlg.offsetHeight + 12 && rect.top > dlg.offsetHeight;
    dlg.style.width = `${width}px`;
    dlg.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, rect.left))}px`;
    dlg.style.top = `${above ? rect.top - dlg.offsetHeight - 6 : rect.bottom + 6}px`;
  }
  dlg.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
}

export function bindCustomControls(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('[data-cselect]').forEach((wrap) => {
    const trigger = wrap.querySelector('button')!;
    trigger.addEventListener('click', () => openPicker(wrap, trigger));
  });
}
