import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/sidecar';
import type { MemoFileLink, MemoIssueLink, MemoLinks, MemoNote, MemosState } from '@/types';
import {
  createMemoPersistCoordinator,
  type MemoPersistCoordinator,
} from '../../../../../src/memo-persist.mjs';

const DEFAULT_NOTE: MemoNote = {
  id: 'memo-1',
  title: '메모 1',
  content: '',
  updatedAt: new Date(0).toISOString(),
};

function cleanLinks(links: MemoLinks | undefined): MemoLinks | undefined {
  if (!links) return undefined;
  const files = Array.isArray(links.files) && links.files.length > 0 ? links.files : undefined;
  const issues = Array.isArray(links.issues) && links.issues.length > 0 ? links.issues : undefined;
  if (!files && !issues) return undefined;
  return { ...(files ? { files } : {}), ...(issues ? { issues } : {}) };
}

function normalizeRepoKey(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Lightweight shared memo state owned by App.tsx (no CodeMirror dependency) so
 * MemoTab, FileDetailView, FileContextMenu, IssuesTab, and CommandPalette share
 * live memo contents, pin state, and bidirectional file/issue links.
 */
export function useMemos() {
  const [notes, setNotes] = useState<MemoNote[]>([DEFAULT_NOTE]);
  const [activeId, setActiveId] = useState<string>('memo-1');
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');

  const notesRef = useRef<MemoNote[]>(notes);
  notesRef.current = notes;
  const activeIdRef = useRef<string>(activeId);
  activeIdRef.current = activeId;
  const loadedRef = useRef(false);

  const persistRef = useRef<MemoPersistCoordinator<MemoNote> | null>(null);
  if (persistRef.current === null) {
    persistRef.current = createMemoPersistCoordinator<MemoNote>({
      persist: async (nextNotes, nextActiveId) => {
        await apiFetch('/api/memos', {
          method: 'PUT',
          body: JSON.stringify({ activeId: nextActiveId, notes: nextNotes }),
        });
      },
      onStatusChange: (status) => {
        setSaveStatus(status);
      },
    });
  }

  const refresh = useCallback(async () => {
    try {
      const data = await apiFetch<MemosState>('/api/memos');
      const nextNotes =
        Array.isArray(data.notes) && data.notes.length > 0
          ? data.notes
          : [
              {
                id: 'memo-1',
                title: '메모 1',
                content: '',
                updatedAt: new Date().toISOString(),
              },
            ];
      const nextActive = nextNotes.some((n) => n.id === data.activeId)
        ? data.activeId
        : nextNotes[0].id;
      persistRef.current?.cancelPending();
      notesRef.current = nextNotes;
      activeIdRef.current = nextActive;
      loadedRef.current = true;
      setNotes(nextNotes);
      setActiveId(nextActive);
    } catch {
      loadedRef.current = true;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      void persistRef.current?.dispose({ flush: loadedRef.current });
    };
  }, [refresh]);

  const flush = useCallback((nextNotes: MemoNote[], nextActiveId: string) => {
    if (!loadedRef.current) return;
    void persistRef.current?.flushNow(nextNotes, nextActiveId);
  }, []);

  const schedule = useCallback((nextNotes: MemoNote[], nextActiveId: string) => {
    if (!loadedRef.current) return;
    persistRef.current?.schedule(nextNotes, nextActiveId);
  }, []);

  const selectNote = useCallback(
    (nextId: string) => {
      if (nextId === activeIdRef.current) return;
      if (!notesRef.current.some((n) => n.id === nextId)) return;
      activeIdRef.current = nextId;
      setActiveId(nextId);
      flush(notesRef.current, nextId);
    },
    [flush],
  );

  const updateContent = useCallback(
    (id: string, content: string) => {
      const now = new Date().toISOString();
      const nextNotes = notesRef.current.map((n) =>
        n.id === id ? { ...n, content, updatedAt: now } : n,
      );
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      schedule(nextNotes, activeIdRef.current);
    },
    [schedule],
  );

  const addNote = useCallback(
    (options?: {
      title?: string;
      content?: string;
      pinned?: boolean;
      links?: MemoLinks;
    }): MemoNote => {
      const current = notesRef.current;
      const newId = `memo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const links = cleanLinks(options?.links);
      const newNote: MemoNote = {
        id: newId,
        title: options?.title?.trim() || `메모 ${current.length + 1}`,
        content: options?.content ?? '',
        updatedAt: new Date().toISOString(),
        ...(options?.pinned === true ? { pinned: true } : {}),
        ...(links ? { links } : {}),
      };
      const nextNotes = [...current, newNote];
      notesRef.current = nextNotes;
      activeIdRef.current = newId;
      setNotes(nextNotes);
      setActiveId(newId);
      flush(nextNotes, newId);
      return newNote;
    },
    [flush],
  );

  const renameNote = useCallback(
    (id: string, title: string) => {
      const clean = title.trim();
      if (!clean) return;
      const now = new Date().toISOString();
      const nextNotes = notesRef.current.map((n) =>
        n.id === id ? { ...n, title: clean, updatedAt: now } : n,
      );
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const deleteNote = useCallback(
    (id: string) => {
      const current = notesRef.current;
      if (current.length <= 1) return;
      const nextNotes = current.filter((n) => n.id !== id);
      const nextActive = activeIdRef.current === id ? nextNotes[0].id : activeIdRef.current;
      notesRef.current = nextNotes;
      activeIdRef.current = nextActive;
      setNotes(nextNotes);
      setActiveId(nextActive);
      flush(nextNotes, nextActive);
    },
    [flush],
  );

  const togglePin = useCallback(
    (id: string) => {
      const now = new Date().toISOString();
      const nextNotes = notesRef.current.map((n) => {
        if (n.id !== id) return n;
        if (n.pinned) {
          const { pinned: _removed, ...rest } = n;
          return { ...rest, updatedAt: now };
        }
        return { ...n, pinned: true, updatedAt: now };
      });
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const linkFile = useCallback(
    (id: string, fileLink: MemoFileLink) => {
      const normRepo = normalizeRepoKey(fileLink.repoPath);
      const normPath = fileLink.path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normRepo || !normPath) return;
      const now = new Date().toISOString();
      let changed = false;
      const nextNotes = notesRef.current.map((n) => {
        if (n.id !== id) return n;
        const existing = n.links?.files || [];
        if (
          existing.some((f) => normalizeRepoKey(f.repoPath) === normRepo && f.path === normPath)
        ) {
          return n;
        }
        changed = true;
        const nextFiles = [...existing, { repoPath: normRepo, path: normPath }].slice(-20);
        return {
          ...n,
          updatedAt: now,
          links: cleanLinks({ ...n.links, files: nextFiles }),
        };
      });
      if (!changed) return;
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const unlinkFile = useCallback(
    (id: string, fileLink: MemoFileLink) => {
      const normRepo = normalizeRepoKey(fileLink.repoPath);
      const normPath = fileLink.path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      const now = new Date().toISOString();
      const nextNotes = notesRef.current.map((n) => {
        if (n.id !== id || !n.links?.files) return n;
        const nextFiles = n.links.files.filter(
          (f) => !(normalizeRepoKey(f.repoPath) === normRepo && f.path === normPath),
        );
        const nextLinks = cleanLinks({ ...n.links, files: nextFiles });
        const { links: _prev, ...rest } = n;
        return { ...rest, updatedAt: now, ...(nextLinks ? { links: nextLinks } : {}) };
      });
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const linkIssue = useCallback(
    (id: string, issueLink: MemoIssueLink) => {
      const num = Number(issueLink.number);
      if (!Number.isSafeInteger(num) || num <= 0) return;
      const normRepo = normalizeRepoKey(issueLink.repoPath) || null;
      const normSlug = issueLink.remoteSlug?.trim() || null;
      const scopeKey = (normSlug || normRepo || '').toLowerCase();
      const now = new Date().toISOString();
      let changed = false;
      const nextNotes = notesRef.current.map((n) => {
        if (n.id !== id) return n;
        const existing = n.links?.issues || [];
        const matchIdx = existing.findIndex((item) => {
          const itemScope = (
            item.remoteSlug ||
            normalizeRepoKey(item.repoPath) ||
            ''
          ).toLowerCase();
          return item.number === num && itemScope === scopeKey;
        });
        if (matchIdx >= 0) {
          if (
            issueLink.titleSnapshot &&
            existing[matchIdx].titleSnapshot !== issueLink.titleSnapshot
          ) {
            changed = true;
            const nextIssues = existing.map((item, idx) =>
              idx === matchIdx ? { ...item, titleSnapshot: issueLink.titleSnapshot } : item,
            );
            return {
              ...n,
              updatedAt: now,
              links: cleanLinks({ ...n.links, issues: nextIssues }),
            };
          }
          return n;
        }
        changed = true;
        const entry: MemoIssueLink = {
          number: num,
          ...(normRepo ? { repoPath: normRepo } : {}),
          ...(normSlug ? { remoteSlug: normSlug } : {}),
          ...(issueLink.titleSnapshot?.trim()
            ? { titleSnapshot: issueLink.titleSnapshot.trim().slice(0, 160) }
            : {}),
        };
        const nextIssues = [...existing, entry].slice(-20);
        return {
          ...n,
          updatedAt: now,
          links: cleanLinks({ ...n.links, issues: nextIssues }),
        };
      });
      if (!changed) return;
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const unlinkIssue = useCallback(
    (id: string, issueLink: Pick<MemoIssueLink, 'number' | 'repoPath' | 'remoteSlug'>) => {
      const num = Number(issueLink.number);
      const targetSlug = issueLink.remoteSlug?.trim().toLowerCase() || '';
      const targetRepo = normalizeRepoKey(issueLink.repoPath);
      const now = new Date().toISOString();
      const nextNotes = notesRef.current.map((n) => {
        if (n.id !== id || !n.links?.issues) return n;
        const nextIssues = n.links.issues.filter((item) => {
          if (item.number !== num) return true;
          const itemSlug = item.remoteSlug?.trim().toLowerCase() || '';
          if (targetSlug && itemSlug) return targetSlug !== itemSlug;
          const itemRepo = normalizeRepoKey(item.repoPath);
          if (targetRepo && itemRepo) return targetRepo !== itemRepo;
          return false;
        });
        const nextLinks = cleanLinks({ ...n.links, issues: nextIssues });
        const { links: _prev, ...rest } = n;
        return { ...rest, updatedAt: now, ...(nextLinks ? { links: nextLinks } : {}) };
      });
      notesRef.current = nextNotes;
      setNotes(nextNotes);
      flush(nextNotes, activeIdRef.current);
    },
    [flush],
  );

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeId) || notes[0] || null,
    [notes, activeId],
  );

  return {
    notes,
    activeId,
    activeNote,
    loading,
    saveStatus,
    selectNote,
    updateContent,
    addNote,
    renameNote,
    deleteNote,
    togglePin,
    linkFile,
    unlinkFile,
    linkIssue,
    unlinkIssue,
    refresh,
  };
}
