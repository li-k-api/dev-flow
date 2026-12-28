import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod/v4';
import { buildModelContextBlocks, type ChatAttachment } from '../../../../../src/chat-context.mjs';

export type { ChatAttachment };

interface HostBridgeCallbacks {
  onToolResult?: (structuredContent: Record<string, unknown>) => void;
  onHostContextChange?: (ctx: McpUiHostContext) => void;
}

let mcpApp: App | null = null;
let mcpConnected = false;
let mcpInitPromise: Promise<boolean> | null = null;
let latestToolResult: Record<string, unknown> | null = null;
const toolResultListeners = new Set<(sc: Record<string, unknown>) => void>();

const ToggleAuxPaneResultSchema = z
  .object({
    isError: z.boolean().optional(),
  })
  .passthrough();

/**
 * Resolves once the host delivers the tool result this MCP App was opened with (it carries
 * the panel's folder and conversation), or after `timeoutMs`. A restored panel gets it a
 * moment after connecting; waiting avoids briefly opening some other folder first.
 */
export function waitForInitialToolResult(timeoutMs: number): Promise<void> {
  if (latestToolResult) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      toolResultListeners.delete(done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    toolResultListeners.add(done);
  });
}

// Antigravity MCP Apps limit concurrent app.callServerTool() calls to 24 in flight.
// Keep generous headroom below the host cap while parallelizing asset and tab loads.
const MAX_CONCURRENT_RPC = 8;
let inFlightRpc = 0;
const rpcQueue: Array<() => void> = [];

function runQueuedRpc<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const exec = () => {
      inFlightRpc += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          inFlightRpc -= 1;
          const next = rpcQueue.shift();
          if (next) next();
        });
    };
    if (inFlightRpc < MAX_CONCURRENT_RPC) {
      exec();
    } else {
      rpcQueue.push(exec);
    }
  });
}

export function isMcpAppMode(): boolean {
  if (mcpConnected) return true;
  if (typeof window === 'undefined') return false;
  return window.parent !== window;
}

function applyMcpHostContext(ctx?: McpUiHostContext | null): void {
  if (!ctx || typeof document === 'undefined') return;
  if (ctx.theme === 'dark' || ctx.theme === 'light') {
    applyDocumentTheme(ctx.theme);
    const root = document.documentElement;
    root.classList.toggle('dark', ctx.theme === 'dark');
    root.classList.toggle('light', ctx.theme === 'light');
    root.style.colorScheme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (document.body) {
    document.body.style.background = 'var(--ui-bg)';
    document.body.style.color = 'var(--ui-fg)';
  }
}

export function initHostBridge(callbacks: HostBridgeCallbacks = {}): Promise<boolean> {
  if (callbacks.onToolResult) {
    toolResultListeners.add(callbacks.onToolResult);
    if (latestToolResult) {
      callbacks.onToolResult(latestToolResult);
    }
  }

  if (typeof window === 'undefined' || window.parent === window) {
    return Promise.resolve(false);
  }

  if (mcpInitPromise) {
    return mcpInitPromise;
  }

  mcpInitPromise = (async () => {
    // aux_pane views fill their container and ignore reported sizes; skip ResizeObserver reflows.
    const app = new App({ name: 'Dev Flow', version: '0.1.0' }, {}, { autoResize: false });
    mcpApp = app;

    // Register handlers BEFORE connect() so initial tool result & host context are never missed.
    app.ontoolresult = (result) => {
      if (result?.structuredContent && typeof result.structuredContent === 'object') {
        latestToolResult = result.structuredContent as Record<string, unknown>;
        for (const listener of toolResultListeners) {
          listener(latestToolResult);
        }
      }
    };

    app.onhostcontextchanged = (ctx) => {
      applyMcpHostContext(ctx);
      callbacks.onHostContextChange?.(ctx);
    };

    try {
      await Promise.race([
        app.connect(),
        new Promise((_, reject) =>
          window.setTimeout(() => reject(new Error('MCP host connect timeout')), 5000),
        ),
      ]);
      mcpConnected = true;
      applyMcpHostContext(app.getHostContext());
      return true;
    } catch {
      mcpConnected = false;
      return false;
    }
  })();

  return mcpInitPromise;
}

export function getUrlToken(): string {
  return new URLSearchParams(window.location.search).get('token') || '';
}

export function getUrlRepoPath(): string | null {
  return new URLSearchParams(window.location.search).get('repoPath');
}

interface DevFlowRpcResponse<T = unknown> {
  ok?: boolean;
  status?: number;
  data?: T & { error?: string };
  text?: string;
  dataUrl?: string;
}

async function callDevFlowRpc<T = unknown>(args: {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  responseType?: 'json' | 'text' | 'dataUrl';
}): Promise<DevFlowRpcResponse<T>> {
  if (!mcpApp || !mcpConnected) {
    throw new Error('MCP App 호스트와 연결되지 않았습니다.');
  }
  const result = await runQueuedRpc(() =>
    mcpApp!.callServerTool({
      name: 'devflow_rpc',
      arguments: args,
    }),
  );
  if (result.isError) {
    const firstText = Array.isArray(result.content)
      ? (result.content.find((c) => c.type === 'text') as { text?: string } | undefined)?.text
      : undefined;
    throw new Error(firstText || 'MCP RPC 호출에 실패했습니다.');
  }
  return (result.structuredContent || {}) as DevFlowRpcResponse<T>;
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  if (isMcpAppMode()) {
    await initHostBridge();
  }

  if (mcpConnected && mcpApp) {
    const method = (options.method || 'GET').toUpperCase() as
      | 'GET'
      | 'POST'
      | 'PUT'
      | 'PATCH'
      | 'DELETE';
    let parsedBody: unknown;
    if (typeof options.body === 'string' && options.body.trim()) {
      try {
        parsedBody = JSON.parse(options.body);
      } catch {
        parsedBody = options.body;
      }
    } else if (options.body !== undefined) {
      parsedBody = options.body;
    }

    const sc = await callDevFlowRpc<T>({ method, path, body: parsedBody, responseType: 'json' });
    if (sc.ok === false) {
      throw new ApiError(sc.data?.error || `HTTP ${sc.status ?? 500}`, sc.status ?? 500, sc.data);
    }
    return (sc.data ?? ({} as T)) as T;
  }

  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data);
  }
  return data;
}

/** Failed API call; keeps the HTTP status and response body (e.g. 409 conflict details). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function fetchRawAsDataUrl(repoPath: string, relPath: string): Promise<string> {
  const qs = new URLSearchParams({ repoPath, path: relPath });
  if (mcpConnected && mcpApp) {
    const sc = await callDevFlowRpc({
      method: 'GET',
      path: `/api/files/raw?${qs.toString()}`,
      responseType: 'dataUrl',
    });
    if (sc.ok === false || !sc.dataUrl) {
      throw new Error(sc.data?.error || `HTTP ${sc.status ?? 500}`);
    }
    return sc.dataUrl;
  }
  const token = getUrlToken();
  if (token) qs.set('token', token);
  return `/api/files/raw?${qs.toString()}`;
}

export async function fetchRawAsText(repoPath: string, relPath: string): Promise<string> {
  const qs = new URLSearchParams({ repoPath, path: relPath });
  if (mcpConnected && mcpApp) {
    const sc = await callDevFlowRpc({
      method: 'GET',
      path: `/api/files/raw?${qs.toString()}`,
      responseType: 'text',
    });
    if (sc.ok === false) {
      throw new Error(sc.text || `HTTP ${sc.status ?? 500}`);
    }
    return sc.text || '';
  }
  const token = getUrlToken();
  if (token) qs.set('token', token);
  const res = await fetch(`/api/files/raw?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export async function fetchRawAtRefAsDataUrl(
  repoPath: string,
  relPath: string,
  ref = 'HEAD',
): Promise<string> {
  const qs = new URLSearchParams({ repoPath, path: relPath, ref });
  if (mcpConnected && mcpApp) {
    const sc = await callDevFlowRpc({
      method: 'GET',
      path: `/api/files/raw-at-ref?${qs.toString()}`,
      responseType: 'dataUrl',
    });
    if (sc.ok === false || !sc.dataUrl) {
      throw new Error(sc.data?.error || `HTTP ${sc.status ?? 500}`);
    }
    return sc.dataUrl;
  }
  const token = getUrlToken();
  if (token) qs.set('token', token);
  return `/api/files/raw-at-ref?${qs.toString()}`;
}

export async function fetchRawAtRefAsText(
  repoPath: string,
  relPath: string,
  ref = 'HEAD',
): Promise<string> {
  const qs = new URLSearchParams({ repoPath, path: relPath, ref });
  if (mcpConnected && mcpApp) {
    const sc = await callDevFlowRpc({
      method: 'GET',
      path: `/api/files/raw-at-ref?${qs.toString()}`,
      responseType: 'text',
    });
    if (sc.ok === false) {
      throw new Error(sc.text || `HTTP ${sc.status ?? 500}`);
    }
    return sc.text || '';
  }
  const token = getUrlToken();
  if (token) qs.set('token', token);
  const res = await fetch(`/api/files/raw-at-ref?${qs.toString()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function toFileUri(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`;
  const encoded = prefixed
    .split('/')
    .map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return `file://${encoded}`;
}

export async function openInNativeFileTab(
  absPath: string,
): Promise<{ ok: boolean; unsupported?: boolean; error?: string }> {
  if (!mcpConnected || !mcpApp) {
    return {
      ok: false,
      unsupported: true,
      error: 'Antigravity MCP App 환경에서만 네이티브 파일 탭을 열 수 있습니다.',
    };
  }
  try {
    const uri = toFileUri(absPath);
    const result = await mcpApp.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      ToggleAuxPaneResultSchema,
    );
    if (result?.isError) {
      return { ok: false, error: '네이티브 파일 탭에서 열지 못했습니다.' };
    }
    return { ok: true };
  } catch (err) {
    const code = (err as { code?: number } | null)?.code;
    const msg = err instanceof Error ? err.message : String(err);
    const unsupported = code === -32601 || /(-32601|method not found)/i.test(msg);
    return {
      ok: false,
      unsupported,
      error: unsupported ? '현재 호스트가 네이티브 파일 탭 열기를 지원하지 않습니다.' : msg,
    };
  }
}

export interface CaptureUploadResponse {
  id: string;
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

export function getHostMediaCapabilities(): {
  contextImage: boolean;
  contextResourceLink: boolean;
  messageImage: boolean;
} {
  if (!mcpConnected || !mcpApp) {
    return { contextImage: false, contextResourceLink: false, messageImage: false };
  }
  const caps = mcpApp.getHostCapabilities() as Record<string, Record<string, unknown>> | undefined;
  return {
    contextImage: Boolean(caps?.updateModelContext?.image),
    contextResourceLink: Boolean(caps?.updateModelContext?.resourceLink),
    messageImage: Boolean(caps?.message?.image),
  };
}

export async function uploadCapture(
  dataUrl: string,
  name?: string,
): Promise<CaptureUploadResponse> {
  return apiFetch<CaptureUploadResponse>('/api/captures', {
    method: 'POST',
    body: JSON.stringify({ dataUrl, name }),
  });
}

export async function sendMessageToCurrentChat(
  prompt: string,
  options?: { images?: Array<{ data: string; mimeType: string }> },
): Promise<{ ok: boolean; unsupported?: boolean; error?: string }> {
  if (!mcpConnected || !mcpApp) {
    return {
      ok: false,
      unsupported: true,
      error: 'Antigravity MCP App 환경에서만 현재 채팅에 바로 요청할 수 있습니다.',
    };
  }
  const caps = mcpApp.getHostCapabilities();
  if (!caps?.message) {
    return {
      ok: false,
      unsupported: true,
      error: '현재 호스트 뷰에서는 채팅 메시지를 바로 전송할 수 없습니다.',
    };
  }
  try {
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
    if (options?.images?.length && (caps.message as Record<string, unknown>).image) {
      for (const img of options.images) {
        content.push({ type: 'image', data: img.data, mimeType: img.mimeType });
      }
    }
    const res = await mcpApp.sendMessage({
      role: 'user',
      content,
    } as Parameters<App['sendMessage']>[0]);
    if (res?.isError) {
      return { ok: false, error: '현재 채팅으로 메시지를 전송하지 못했습니다.' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function startAgentConversation(
  prompt: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!mcpConnected || !mcpApp) {
    return { ok: false, error: 'Antigravity MCP App 환경에서만 새 대화를 시작할 수 있습니다.' };
  }
  const caps = mcpApp.getHostCapabilities();
  if (!caps?.message) {
    return {
      ok: false,
      error: '현재 호스트 뷰에서는 대화를 바로 시작할 수 없습니다.',
    };
  }
  try {
    const res = await mcpApp.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      _meta: { 'com.google.antigravity/message': { target: 'new' } },
    } as Parameters<App['sendMessage']>[0]);
    if (res?.isError) {
      return { ok: false, error: '새 대화로 메시지를 전송하지 못했습니다.' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

type ChatAttachMode = 'mcp' | 'clipboard';

function canUpdateModelContext(): boolean {
  return Boolean(mcpConnected && mcpApp?.getHostCapabilities()?.updateModelContext);
}

export async function attachContextToChat(payload: ChatAttachment): Promise<ChatAttachMode> {
  if (mcpApp && canUpdateModelContext()) {
    await mcpApp.updateModelContext({
      content: buildModelContextBlocks([payload]),
    });
    return 'mcp';
  }
  await copyTextToClipboard(payload.comment);
  return 'clipboard';
}

/**
 * Attach several items at once. In MCP App mode, sends one block per item with shared
 * `com.google.antigravity/ui` group metadata so the host collapses them into one pill.
 */
export async function attachManyToChat(
  payloads: ChatAttachment[],
  options?: { groupLabel?: string },
): Promise<ChatAttachMode> {
  if (payloads.length === 0) {
    if (mcpApp && canUpdateModelContext()) {
      await mcpApp.updateModelContext({ content: [] });
      return 'mcp';
    }
    return 'clipboard';
  }
  if (payloads.length === 1) return attachContextToChat(payloads[0]);
  if (mcpApp && canUpdateModelContext()) {
    await mcpApp.updateModelContext({
      content: buildModelContextBlocks(payloads, options),
    });
    return 'mcp';
  }
  await copyTextToClipboard(payloads.map((p) => p.comment).join('\n'));
  return 'clipboard';
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window !== 'undefined' && typeof window.focus === 'function') {
    try {
      window.focus();
    } catch {
      // Ignore focus errors
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  // Fallback: copy through a hidden textarea. It needs focus, so put focus back afterwards
  // (otherwise the editor or input the user was in loses it).
  const previouslyFocused =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  try {
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    previouslyFocused?.focus({ preventScroll: true });
  }
}

function parseColorLuminance(colorStr: string): number | null {
  const s = colorStr.trim();
  if (!s) return null;
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  let r: number;
  let g: number;
  let b: number;
  if (hex) {
    const h =
      hex[1].length === 3
        ? hex[1]
            .split('')
            .map((c) => c + c)
            .join('')
        : hex[1];
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    const rgb = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!rgb) return null;
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function syncThemeFromHost(): void {
  if (mcpConnected && mcpApp) {
    applyMcpHostContext(mcpApp.getHostContext());
    return;
  }
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--background');
  const lum = parseColorLuminance(bg);
  const isDark =
    lum !== null ? lum < 0.5 : window.matchMedia('(prefers-color-scheme: dark)').matches;
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.classList.toggle('light', !isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  if (document.body) {
    document.body.style.background = 'var(--ui-bg)';
    document.body.style.color = 'var(--ui-fg)';
  }
}
