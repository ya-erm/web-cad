import type { CadDocument, DocTab } from '../core/types';
import { t } from '../i18n';

export type DeleteTabOp = { op:'deleteTab' } & ({ id:string; name?:never } | { name:string; id?:never });

/** Live references only. Derived sources from a version or another document
 * have qualified IDs and do not depend on the current workspace's tab. */
export function documentTabs(doc: CadDocument) {
  const dependents = new Map<string, Set<DocTab>>();
  for (const tab of doc.tabs) {
    const addReference = (id: string) => {
      let refs = dependents.get(id);
      if (!refs) dependents.set(id, refs = new Set());
      refs.add(tab);
    };
    if (tab.type === 'partStudio') {
      for (const f of tab.features) if (f.type === 'derived') addReference(f.params.studioId);
    } else if (tab.type === 'assembly') {
      for (const i of tab.instances) addReference(i.assemblyId ?? i.studioId);
    } else {
      for (const view of tab.drawing.views) addReference(view.studioId);
      if (tab.drawing.bom) addReference(tab.drawing.bom.assemblyId);
    }
  }
  return doc.tabs.map(({id,name,type}) => ({
    id, name, type, active: doc.activeTab === id, usedBy: [...(dependents.get(id) ?? [])].map(tab => tab.name),
  }));
}

export function removeTab(doc: CadDocument, op: DeleteTabOp) {
  const key = op.id !== undefined ? 'id' : 'name';
  const value = op[key];
  if (typeof value !== 'string' || !value.trim() || (op.id !== undefined && op.name !== undefined))
    throw Error(t('Specify either a tab name or a tab ID.'));
  const matches = documentTabs(doc).filter(tab => tab[key] === value);
  if (!matches.length) throw Error(t('Tab not found') + ' · ' + value);
  if (matches.length !== 1) throw Error(t('Ambiguous tab name. Use a tab ID.') + ' · ' + value);
  const target = matches[0];
  if (doc.tabs.length === 1) throw Error(t('Cannot delete the last tab.'));
  if (target.usedBy.length) throw Error(target.name + ' · ' + t('Tab is in use by') + ' · ' + target.usedBy.join(', '));
  const tabs = doc.tabs.filter(tab => tab.id !== target.id);
  return { target, doc:{ ...doc, tabs, activeTab:target.active ? tabs[0].id : doc.activeTab } };
}
