import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { startSaveGuards, useDoc } from './store/docStore';
import { DocumentsPage } from './ui/DocumentsPage';
import { Editor } from './ui/Editor';
import { requestPersistentStorage } from './store/persistence';
import { startFolder } from './store/folderStore';
import { startVersions } from './store/versions';
import { startCompare } from './store/compare';
import { startLinkChecks } from './store/linkedSources';
import { TooltipLayer } from './ui/Tooltip';
import { documentsHash } from './ui/documentsLocation';
import { isHelpHash } from './help/toc';
import { documentHash } from './documentRoute';
import { startCloudSync } from './cloud/sync';

// Help (#/help/<lang>/<page>) is a separate chunk, loaded only when opened.
const HelpPage = lazy(() => import('./help/HelpPage'));
const AdminPage = lazy(() => import('./assistant/Admin'));

function docIdFromHash() {
  const m = /^#\/doc\/([\w-]+)/.exec(location.hash);
  return m ? m[1] : null;
}

export default function App() {
  const [docId, setDocId] = useState<string | null>(docIdFromHash());
  const doc = useDoc((s) => s.doc);
  const [missing, setMissing] = useState(false);
  const [help, setHelp] = useState(isHelpHash(location.hash));
  const [admin, setAdmin] = useState(location.hash === '#/assistant-admin');
  const cloudTab = useRef<{ id: string; tab: string } | null>(null);

  useEffect(() => {
    void requestPersistentStorage();
    // the last edits saved when the page is hidden or closed
    startSaveGuards();
    const stopCloudSync = startCloudSync();
    // a folder on the computer chosen earlier (Chrome / Edge): its linked documents are saved to their files
    void startFolder();
    // versions and history of the open document
    startVersions();
    startCompare();
    // Derived from other documents: their copies compared with the documents now (an update offered)
    startLinkChecks();
    const onHash = () => {
      setDocId(docIdFromHash());
      setHelp(isHelpHash(location.hash));
      setAdmin(location.hash === '#/assistant-admin');
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      stopCloudSync();
    };
  }, []);

  useEffect(() => {
    if (!docId) {
      if (useDoc.getState().doc) useDoc.getState().closeDocument();
      return;
    }
    if (useDoc.getState().doc?.id === docId) return;
    const preferredTab = cloudTab.current?.id === docId ? cloudTab.current.tab : undefined;
    cloudTab.current = null;
    void useDoc
      .getState()
      .openDocument(docId, preferredTab)
      .then((ok) => {
        if (!ok) {
          setMissing(true);
          location.hash = '';
        }
      });
  }, [docId]);

  useEffect(() => {
    if (help) return; // the help page sets its own title
    if (doc) document.title = `${doc.name} — WebCAD`;
    else document.title = 'WebCAD';
  }, [doc, help]);

  void missing;
  if (admin) return <Suspense fallback={null}><AdminPage /></Suspense>;
  if (help)
    return (
      <Suspense fallback={null}>
        <HelpPage />
      </Suspense>
    );
  return (
    <>
      {docId && doc?.id === docId ? (
        <Editor
          key={docId}
          onBack={() => {
            try {
              const saved = JSON.parse(sessionStorage.getItem('webcad.docsView') ?? 'null');
              location.hash = saved ? documentsHash(saved) : '#/documents';
            } catch {
              location.hash = '#/documents';
            }
          }}
          onCloudOpen={(id, tab) => {
            cloudTab.current = { id, tab };
            location.hash = documentHash(id);
          }}
        />
      ) : docId ? null : (
        <DocumentsPage onOpen={(id) => (location.hash = documentHash(id))} />
      )}
      <TooltipLayer />
    </>
  );
}
