import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDocumentInNewTab, openPreparedDocumentInNewTab } from './documentRoute';

afterEach(() => vi.unstubAllGlobals());

function mockBrowser() {
  const tab = { opener: {}, sessionStorage: { clear: vi.fn() }, location: { replace: vi.fn() }, close: vi.fn() };
  const open = vi.fn((): typeof tab | null => tab);
  vi.stubGlobal('window', { open, location: { href: 'https://webcad.example/app/#/help/en/documents' } });
  return { open, tab };
}

describe('opening a document in a new tab', () => {
  it('opens a known local document directly without an opener', () => {
    const { open } = mockBrowser();
    openDocumentInNewTab('doc-1');
    expect(open).toHaveBeenCalledWith('#/doc/doc-1', '_blank', 'noopener');
  });

  it('opens the tab before preparing the document and then navigates it to the resolved ID', async () => {
    const { open, tab } = mockBrowser();
    await openPreparedDocumentInNewTab(async () => {
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(tab.opener).toBeNull();
      expect(tab.sessionStorage.clear).toHaveBeenCalledOnce();
      expect(tab.location.replace).not.toHaveBeenCalled();
      return 'resolved-id';
    });
    expect(tab.location.replace).toHaveBeenCalledWith('https://webcad.example/app/#/doc/resolved-id');
  });

  it('closes the new tab if preparation fails', async () => {
    const { tab } = mockBrowser();
    const error = new Error('File unavailable');
    await expect(openPreparedDocumentInNewTab(() => Promise.reject(error))).rejects.toBe(error);
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it('leaves the document untouched if the browser blocks an async opening', async () => {
    const { open } = mockBrowser();
    open.mockReturnValue(null);
    const prepare = vi.fn(async () => 'doc-1');
    await expect(openPreparedDocumentInNewTab(prepare)).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
  });
});
