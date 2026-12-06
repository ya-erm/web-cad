import { useState } from 'react';
import { t } from '../i18n';
import type { ContextMenuItem } from '../store/editorStore';

type SelectionItem = { id: string; name: string };

export function useDocumentSelection<T extends SelectionItem>(scope: string, items: T[]) {
  const [selection, setSelection] = useState({ scope, ids: new Set<string>() });
  const ids = selection.scope === scope ? selection.ids : new Set<string>();
  const selected = items.filter((item) => ids.has(item.id));
  if (selection.scope !== scope || selected.length !== ids.size) {
    setSelection({ scope, ids: new Set(selected.map((item) => item.id)) });
  }
  const update = (change: (ids: Set<string>) => Set<string>) => {
    setSelection((current) => current.scope === scope ? { scope, ids: change(current.ids) } : current);
  };
  const toggle = (id: string) => update((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return {
    selected,
    count: items.length,
    active: selected.length > 0,
    has: (id: string) => ids.has(id),
    toggle,
    menuItem: (id: string, disabled: boolean): ContextMenuItem => ({
      label: t(ids.has(id) ? 'Deselect item' : 'Select item'),
      icon: ids.has(id) ? 'close' : 'check',
      disabled,
      action: () => { if (!disabled) toggle(id); },
    }),
    selectAll: () => update(() => new Set(items.map((item) => item.id))),
    clear: () => update(() => new Set()),
    finish: (targets: readonly T[], results: PromiseSettledResult<unknown>[], errorText = (error: unknown) =>
      error instanceof Error ? error.message : String(error)) => {
      const completed = new Set<string>();
      const errors = results.flatMap((result, index) => {
        const { id, name } = targets[index];
        if (result.status === 'rejected') return [`${name} — ${errorText(result.reason)}`];
        completed.add(id);
        return [];
      });
      update((previous) => new Set([...previous].filter((id) => !completed.has(id))));
      if (errors.length) throw new Error(errors.join('\n'));
    },
  };
}
