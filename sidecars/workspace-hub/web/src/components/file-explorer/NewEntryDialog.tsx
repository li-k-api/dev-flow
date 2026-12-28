import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export type NewEntryKind = 'file' | 'dir';

export interface NewEntryRequest {
  kind: NewEntryKind;
  /** Folder the new entry goes in ('' = workspace root). */
  parentDir: string;
}

interface NewEntryDialogProps {
  request: NewEntryRequest | null;
  onOpenChange: (open: boolean) => void;
  /** Creates the entry; a thrown error is shown in the dialog, which stays open. */
  onSubmit: (kind: NewEntryKind, relPath: string) => Promise<void>;
}

/** Asks for the workspace-relative path of a new file or folder. */
export function NewEntryDialog({ request, onOpenChange, onSubmit }: NewEntryDialogProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!request) return;
    const prefix = request.parentDir ? `${request.parentDir.replace(/\/+$/, '')}/` : '';
    setValue(prefix);
    setError(null);
    setSaving(false);
    // Put the caret after the folder prefix so only the new name needs typing.
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prefix.length, prefix.length);
      }
    });
  }, [request]);

  const kind = request?.kind ?? 'file';
  const label = kind === 'dir' ? '폴더' : '파일';
  const trimmed = value.trim().replace(/\/+$/, '');
  const name = trimmed.split('/').pop() || '';

  return (
    <Dialog open={Boolean(request)} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>새 {label}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name || saving) return;
            setSaving(true);
            setError(null);
            try {
              await onSubmit(kind, trimmed);
              onOpenChange(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setSaving(false);
            }
          }}
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[var(--ui-soft)]">
              워크스페이스 기준 경로
            </span>
            <Input
              ref={inputRef}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(null);
              }}
              placeholder={kind === 'dir' ? 'src/components' : 'src/utils/format.ts'}
              aria-label={`새 ${label} 경로`}
              aria-invalid={error ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              className="font-mono-code"
            />
          </label>
          {error ? (
            <p role="alert" className="text-[11.5px] text-[var(--ui-bad)]">
              {error}
            </p>
          ) : (
            <p className="text-[11.5px] text-[var(--ui-muted)]">
              /로 하위 폴더까지 한 번에 만들 수 있어요. 같은 이름이 있으면 만들지 않아요.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" variant="default" disabled={saving || !name}>
              {saving ? '만드는 중…' : '만들기'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
