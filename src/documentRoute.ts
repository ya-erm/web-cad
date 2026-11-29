import { t } from './i18n';

export function documentHash(id: string): string {
  return `#/doc/${id}`;
}

export function openDocumentInNewTab(id: string): void {
  window.open(documentHash(id), '_blank', 'noopener');
}

export async function openPreparedDocumentInNewTab(prepare: () => Promise<string>): Promise<void> {
  // Open the tab during the click, before loading a file or downloading a project.
  const tab = window.open('', '_blank');
  if (!tab) throw new Error(t('Allow pop-ups to open the document in a new tab.'));
  tab.opener = null;
  // The browser already copied session storage, including the agent tab ID, when it created the tab.
  try {
    tab.sessionStorage.clear();
  } catch {
    // Session storage can be unavailable.
  }
  try {
    const id = await prepare();
    tab.location.replace(new URL(documentHash(id), window.location.href).href);
  } catch (error) {
    tab.close();
    throw error;
  }
}
