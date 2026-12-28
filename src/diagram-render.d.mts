export interface DiagramRenderOutcome {
  ok: boolean;
  svg?: string;
  error?: string;
  unsupported?: boolean;
}

export function renderMermaidToSafeSvg(
  source: string,
  options?: { theme?: 'light' | 'dark' },
): DiagramRenderOutcome;
