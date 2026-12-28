import {
  attachContextToChat,
  attachManyToChat,
  type ChatAttachment,
  copyTextToClipboard,
  openInNativeFileTab,
  sendMessageToCurrentChat,
  startAgentConversation,
} from '@/lib/sidecar';

type Notify = (msg: string, isError?: boolean) => void;

export type PromptDeliveryMode = 'chat' | 'attach' | 'new-chat';

/** Copy text and show the standard success / failure notice. */
export async function copyAndNotify(
  text: string,
  successMessage: string,
  onNotify: Notify,
): Promise<boolean> {
  const ok = await copyTextToClipboard(text);
  onNotify(ok ? successMessage : '복사에 실패했습니다.', !ok);
  return ok;
}

/**
 * Attach context (one item or several) to the chat and show the standard notice. Where no
 * chat bridge exists, attaching falls back to the clipboard and the notice says so.
 */
export async function attachAndNotify(
  payload: ChatAttachment | ChatAttachment[],
  label: string,
  onNotify: Notify,
  options?: { groupLabel?: string },
): Promise<void> {
  try {
    const mode = Array.isArray(payload)
      ? await attachManyToChat(payload, options ?? { groupLabel: label })
      : await attachContextToChat(payload);
    if (mode === 'mcp') {
      onNotify(`채팅 컨텍스트로 첨부했습니다: ${label}`);
    } else {
      onNotify('클립보드에 복사되었습니다. 채팅창에 붙여넣기하세요.');
    }
  } catch (err) {
    onNotify(`컨텍스트 첨부 실패: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

/**
 * Dispatch an AI prompt to the current chat, attach it as a context pill, or start a new
 * conversation. Outside MCP App mode (e.g. local browser dev), gracefully falls back to
 * clipboard copy via `attachAndNotify`.
 */
export async function dispatchPromptOrAttach({
  delivery,
  prompt,
  attachment,
  label,
  onNotify,
  images,
}: {
  delivery: PromptDeliveryMode;
  prompt: string;
  attachment: ChatAttachment;
  label: string;
  onNotify: Notify;
  images?: Array<{ data: string; mimeType: string }>;
}): Promise<void> {
  if (delivery === 'attach') {
    await attachAndNotify(attachment, label, onNotify);
    return;
  }
  if (delivery === 'new-chat') {
    const res = await startAgentConversation(prompt);
    if (res.ok) {
      onNotify(`새 대화로 요청했습니다: ${label}`);
      return;
    }
    const copied = await copyTextToClipboard(prompt);
    onNotify(
      copied
        ? `${res.error || '새 대화 시작 실패'} · 클립보드에 복사했습니다.`
        : res.error || '새 대화 시작 실패',
      !copied,
    );
    return;
  }
  const res = await sendMessageToCurrentChat(prompt, images ? { images } : undefined);
  if (res.ok) {
    onNotify(`현재 채팅에 요청했습니다: ${label}`);
    return;
  }
  if (res.unsupported) {
    await attachAndNotify(attachment, label, onNotify);
    return;
  }
  onNotify(`채팅 전송 실패: ${res.error || '알 수 없는 오류'}`, true);
}

/**
 * Open a workspace file in an Antigravity native side-pane file tab (`toggle-aux-pane`).
 * Falls back to copying the absolute path to the clipboard when unsupported (-32601) or errored.
 */
export async function openNativeTabAndNotify(
  absPath: string,
  relPath: string,
  onNotify: Notify,
): Promise<boolean> {
  const res = await openInNativeFileTab(absPath);
  if (res.ok) {
    onNotify(`Antigravity 파일 탭에서 열었습니다: ${relPath}`);
    return true;
  }
  const copied = await copyTextToClipboard(absPath);
  if (res.unsupported) {
    onNotify(
      copied
        ? `네이티브 파일 탭 열기가 지원되지 않아 경로를 복사했습니다: ${relPath}`
        : res.error || '네이티브 파일 탭 열기를 지원하지 않는 환경입니다.',
      !copied,
    );
  } else {
    onNotify(
      copied
        ? `${res.error || '파일 탭 열기 실패'} · 경로를 복사했습니다.`
        : res.error || '파일 탭에서 열지 못했습니다.',
      true,
    );
  }
  return false;
}
