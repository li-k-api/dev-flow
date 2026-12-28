import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderMermaidToSafeSvg } from '../src/diagram-render.mjs';

describe('diagram-render', () => {
  it('renders valid flowchart and sequence diagrams as sanitized pure SVG without foreignObject', () => {
    const flow = renderMermaidToSafeSvg('flowchart LR\n  A[Start] --> B[End]', { theme: 'light' });
    assert.equal(flow.ok, true);
    assert.match(flow.svg, /<svg\b/i);
    assert.equal(/<script\b/i.test(flow.svg), false);
    assert.equal(/<foreignObject\b/i.test(flow.svg), false);

    const seq = renderMermaidToSafeSvg(
      'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi',
      { theme: 'dark' },
    );
    assert.equal(seq.ok, true);
    assert.match(seq.svg, /<svg\b/i);
    assert.equal(/<script\b/i.test(seq.svg), false);
  });

  it('strips dangerous markup inside node labels', () => {
    const res = renderMermaidToSafeSvg('flowchart TD\n  A["<script>alert(1)</script>Safe"] --> B');
    assert.equal(res.ok, true);
    assert.equal(/<script\b/i.test(res.svg), false);
    assert.equal(/\bonerror\s*=/i.test(res.svg), false);
  });

  it('isolates unsupported diagram types and syntax errors without throwing', () => {
    const gantt = renderMermaidToSafeSvg(
      'gantt\n  title Plan\n  section A\n  Task :a1, 2026-01-01, 2d',
    );
    assert.equal(gantt.ok, false);
    assert.equal(gantt.unsupported, true);
    assert.match(gantt.error, /지원하지 않는 다이어그램/);

    const bad = renderMermaidToSafeSvg('invalidHeader\n  A --> B');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /문법 오류/);

    const empty = renderMermaidToSafeSvg('   ');
    assert.equal(empty.ok, false);

    const huge = renderMermaidToSafeSvg('a'.repeat(65 * 1024));
    assert.equal(huge.ok, false);
  });
});
