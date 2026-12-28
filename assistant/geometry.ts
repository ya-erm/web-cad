// Private entry point bundled only for the isolated geometry service.
// Reuse the editor's exact validation, naming, picking and preview code. Never
// call apply(), invoke live API commands or pass authorization to the page.
import { useDoc, activeTab } from '../src/store/docStore';
import { useEditor } from '../src/store/editorStore';
import { browserHost } from '../src/agent/browser';
import { configuredFeatures } from '../src/core/config';
import { setLang } from '../src/i18n';
import { inspect } from '../src/assistant/api';
import { prepare } from '../src/assistant/proposal';
import type { CadDocument, SelRef } from '../src/core/types';

type Input = {
  doc: CadDocument; refs: SelRef[]; ops: {op:string}[]; language:'ru'|'en';
  draft?: {editing:any; sketch:any};
};
async function geometry({doc,refs,ops,language,draft}:Input) {
  setLang(language === 'ru' ? 'ru' : 'en');
  useDoc.setState({doc,readOnly:false});
  const tab = activeTab(doc);
  if (!tab) throw Error('Missing active tab');
  if (tab.type === 'partStudio') {
    const features = configuredFeatures(tab).slice(0,tab.rollback ?? undefined);
    const build = await browserHost.kernel(doc,tab).build(features);
    useEditor.setState({build});
  }
  if (draft) useEditor.setState({editing:draft.editing,sketch:draft.sketch});
  if (ops[0]?.op === 'inspect') {
    const data = await inspect(ops, new AbortController().signal);
    return {feedback:JSON.stringify(data).slice(0,24000)};
  }
  const proposal = await prepare(doc,useEditor.getState().editing,ops,refs);
  return {preview:proposal.preview,review:!!proposal.review};
}
Object.assign(window,{geometry});
