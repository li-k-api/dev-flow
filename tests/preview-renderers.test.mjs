import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  collectJsonMatchPaths,
  createCachedAssetLoader,
  joinJsonMatchKey,
  parseDelimitedTable,
  parseEnvFile,
  parseJsonc,
  renderMarkdownToSafeHtml,
} from '../src/preview-parsers.mjs';

describe('preview-parsers', () => {
  it('renders GFM Markdown safely (headings, tables, checklists, code blocks, XSS escape, relative assets)', () => {
    const md = [
      '# Title',
      '',
      'Text with **bold**, *italic*, ~~strike~~, `code_var`.',
      '',
      '- [x] Done task',
      '- [ ] Todo task',
      '',
      '| Name | Count |',
      '| :--- | ---: |',
      '| Alpha | 12 |',
      '',
      '```js',
      'const x = "<script>alert(1)</script>";',
      '```',
      '',
      'Bad HTML: <script>alert(2)</script>',
      'Bad Link: [click](javascript:alert(3))',
      'Image: ![Logo](../assets/logo.svg)',
    ].join('\n');

    const html = renderMarkdownToSafeHtml(md, {
      resolveAssetUrl: (u) => `/api/files/raw?path=${encodeURIComponent(u)}`,
    });

    assert.match(html, /<h1>Title<\/h1>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<em>italic<\/em>/);
    assert.match(html, /<del>strike<\/del>/);
    assert.match(html, /<code>code_var<\/code>/);
    assert.match(html, /<input type="checkbox" disabled checked \/>/);
    assert.match(html, /<input type="checkbox" disabled \/>/);
    assert.match(
      html,
      /<table><thead><tr><th style="text-align:left">Name<\/th><th style="text-align:right">Count<\/th>/,
    );
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
    assert.ok(!html.includes('javascript:alert'));
    assert.match(html, /src="\/api\/files\/raw\?path=\.\.%2Fassets%2Flogo\.svg"/);
    assert.match(
      html,
      /<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">js<\/span><button type="button" class="md-code-copy-btn" data-md-copy="true"[^>]*>.*<\/button><\/div><pre><code>const x = &quot;&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;;<\/code><\/pre><\/div>/,
    );
  });

  it('renders code block header and copy button for untagged and unclosed fenced blocks', () => {
    const md = ['```', 'echo "<hi>"', '```', '', '~~~ts', 'const a = 1;'].join('\n');
    const html = renderMarkdownToSafeHtml(md);

    assert.match(
      html,
      /<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang" aria-hidden="true"><\/span><button type="button" class="md-code-copy-btn" data-md-copy="true"/,
    );
    assert.match(html, /<pre><code>echo &quot;&lt;hi&gt;&quot;<\/code><\/pre>/);
    assert.match(
      html,
      /<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">ts<\/span><button type="button" class="md-code-copy-btn" data-md-copy="true"/,
    );
    assert.match(html, /<pre><code>const a = 1;<\/code><\/pre>/);
  });

  it('renders mermaid fenced code blocks with diagram stage, toggle, error slot, and escaped source', () => {
    const md = ['```mermaid', 'flowchart LR', '  A["<script>x</script>"] --> B', '```'].join('\n');
    const html = renderMarkdownToSafeHtml(md);

    assert.match(html, /class="md-code-block md-diagram-block"/);
    assert.match(html, /data-md-diagram="mermaid"/);
    assert.match(html, /data-md-diagram-view="diagram"/);
    assert.match(html, /data-md-diagram-toggle="true"/);
    assert.match(html, /data-md-copy="true"/);
    assert.match(html, /data-md-diagram-stage="true"/);
    assert.match(html, /data-md-diagram-error="true" hidden/);
    assert.ok(!html.includes('<script>x</script>'));
    assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  });

  it('supports breaks and unescapeNewlines options for GitHub issue bodies', () => {
    const singleNewlineMd = 'First line\nSecond line';
    assert.equal(renderMarkdownToSafeHtml(singleNewlineMd), '<p>First line Second line</p>');
    assert.equal(
      renderMarkdownToSafeHtml(singleNewlineMd, { breaks: true }),
      '<p>First line<br /> Second line</p>',
    );

    const escapedIssueBody =
      '## 왜 하나요?\n- 설명입니다.\\n\\n## 끝나면 뭐가 달라지나요?\n\\n- [ ] 체크리스트\n- [x] 완료 `\\n`';
    const rendered = renderMarkdownToSafeHtml(escapedIssueBody, {
      breaks: true,
      unescapeNewlines: true,
    });
    assert.match(rendered, /<h2>왜 하나요\?<\/h2>/);
    assert.match(rendered, /<h2>끝나면 뭐가 달라지나요\?<\/h2>/);
    assert.match(rendered, /<input type="checkbox" disabled \/> <span>체크리스트<\/span>/);
    assert.match(
      rendered,
      /<input type="checkbox" disabled checked \/> <span>완료 <code>\\n<\/code><\/span>/,
    );

    const singleLineEscaped = '## 제목\\n- 첫째\\n- 둘째';
    const singleLineRendered = renderMarkdownToSafeHtml(singleLineEscaped, {
      breaks: true,
      unescapeNewlines: true,
    });
    assert.match(singleLineRendered, /<h2>제목<\/h2>/);
    assert.match(singleLineRendered, /<li>첫째<\/li><li>둘째<\/li>/);
  });

  it('parses JSON and JSONC with comments and trailing commas', () => {
    const raw = [
      '{',
      '  // line comment',
      '  "url": "https://example.com/a//b",',
      '  /* block comment */',
      '  "items": [1, 2,],',
      '}',
    ].join('\n');
    const res = parseJsonc(raw);
    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { url: 'https://example.com/a//b', items: [1, 2] });

    const invalid = parseJsonc('{ bad json ');
    assert.equal(invalid.ok, false);
    assert.ok(invalid.error);
  });

  it('parses CSV and TSV with quoted commas and escaped double quotes', () => {
    const csv = 'id,name,notes\n1,"Kim, Min","Says ""Hello"""\n2,Lee,Plain\n';
    const parsedCsv = parseDelimitedTable(csv, ',');
    assert.deepEqual(parsedCsv.headers, ['id', 'name', 'notes']);
    assert.deepEqual(parsedCsv.rows, [
      ['1', 'Kim, Min', 'Says "Hello"'],
      ['2', 'Lee', 'Plain'],
    ]);

    const tsv = 'a\tb\n10\t20\n';
    const parsedTsv = parseDelimitedTable(tsv, '\t');
    assert.deepEqual(parsedTsv.headers, ['a', 'b']);
    assert.deepEqual(parsedTsv.rows, [['10', '20']]);
  });

  it('parses .env files with comments, export prefix, quotes, and secret flags', () => {
    const env = [
      '# comment',
      'PORT=3000',
      'export API_KEY="secret-value-123" # inline comment',
      "PUBLIC_URL='https://dev.local'",
    ].join('\n');
    const entries = parseEnvFile(env);
    assert.deepEqual(entries, [
      { key: 'PORT', value: '3000', line: 2, isSecret: false },
      { key: 'API_KEY', value: 'secret-value-123', line: 3, isSecret: true },
      { key: 'PUBLIC_URL', value: 'https://dev.local', line: 4, isSecret: false },
    ]);
  });

  it('computes JSON match paths in a single iterative pass without collisions', () => {
    assert.equal(collectJsonMatchPaths({ a: 1 }, ''), null);
    assert.equal(collectJsonMatchPaths({ a: 1 }, '   '), null);

    const sample = {
      user: {
        name: 'Alice',
        nested: { role: 'viewer' },
      },
      items: [{ title: 'first' }, { title: 'needle-item' }],
      'a.b': { c: 'flat' },
      a: { b: { c: 'nested' } },
      'slash/key[0]': 'special',
    };

    const deep = collectJsonMatchPaths(sample, 'NEEDLE');
    assert.ok(deep);
    const itemsKey = joinJsonMatchKey('', 'items', false);
    const item1Key = joinJsonMatchKey(itemsKey, '1', true);
    const titleKey = joinJsonMatchKey(item1Key, 'title', false);
    assert.equal(deep.matchCount, 1);
    assert.equal(deep.visiblePaths.has(''), true);
    assert.equal(deep.visiblePaths.has(itemsKey), true);
    assert.equal(deep.visiblePaths.has(item1Key), true);
    assert.equal(deep.visiblePaths.has(titleKey), true);
    assert.equal(deep.visiblePaths.has(joinJsonMatchKey('', 'user', false)), false);
    assert.equal(deep.expandPaths.has(''), true);
    assert.equal(deep.expandPaths.has(itemsKey), true);
    assert.equal(deep.expandPaths.has(item1Key), true);

    const parentMatch = collectJsonMatchPaths(sample, 'user');
    assert.ok(parentMatch);
    const userKey = joinJsonMatchKey('', 'user', false);
    const nestedKey = joinJsonMatchKey(userKey, 'nested', false);
    assert.equal(parentMatch.matchCount, 1);
    assert.equal(parentMatch.matchedSubtreePaths.has(userKey), true);
    assert.equal(parentMatch.expandPaths.has(''), true);
    assert.equal(parentMatch.expandPaths.has(userKey), false);
    assert.equal(parentMatch.expandPaths.has(nestedKey), false);

    const flatKey = joinJsonMatchKey('', 'a.b', false);
    const flatLeafKey = joinJsonMatchKey(flatKey, 'c', false);
    const nestedAKey = joinJsonMatchKey('', 'a', false);
    const nestedBKey = joinJsonMatchKey(nestedAKey, 'b', false);
    const nestedLeafKey = joinJsonMatchKey(nestedBKey, 'c', false);
    assert.notEqual(flatKey, nestedBKey);
    assert.notEqual(flatLeafKey, nestedLeafKey);
    const specialKey = joinJsonMatchKey('', 'slash/key[0]', false);
    const collisionCheck = collectJsonMatchPaths(sample, 'flat');
    assert.ok(collisionCheck);
    assert.equal(collisionCheck.visiblePaths.has(flatLeafKey), true);
    assert.equal(collisionCheck.visiblePaths.has(nestedLeafKey), false);
    assert.equal(collisionCheck.visiblePaths.has(specialKey), false);

    // Primitive root values
    const primHit = collectJsonMatchPaths('hello world', 'world');
    assert.ok(primHit);
    assert.equal(primHit.matchCount, 1);
    assert.equal(primHit.visiblePaths.has(''), true);
    const primMiss = collectJsonMatchPaths(42, 'abc');
    assert.ok(primMiss);
    assert.equal(primMiss.matchCount, 0);
    assert.equal(primMiss.visiblePaths.size, 0);

    // Deeply nested JSON (depth 1500) must not throw RangeError
    let root = { leaf: 'found-deep' };
    for (let i = 0; i < 1500; i += 1) {
      root = { next: root };
    }
    const deepRes = collectJsonMatchPaths(root, 'found-deep');
    assert.ok(deepRes);
    assert.equal(deepRes.matchCount, 1);
    assert.equal(deepRes.visiblePaths.size, 1502);
  });

  it('deduplicates, parallelizes, enforces budget, and isolates failures in createCachedAssetLoader', async () => {
    const deferreds = new Map();
    let inFlight = 0;
    let maxInFlight = 0;
    const calls = [];

    const loader = createCachedAssetLoader((key) => {
      calls.push(key);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve, reject) => {
        deferreds.set(key, {
          resolve: (val) => {
            inFlight -= 1;
            resolve(val);
          },
          reject: (err) => {
            inFlight -= 1;
            reject(err);
          },
        });
      });
    }, 3);

    // Parallel distinct calls plus duplicate and over-budget keys
    const pA1 = loader('a.png');
    const pA2 = loader('a.png');
    const pB = loader('b.png');
    const pC = loader('c.png');
    const pD = loader('d.png'); // exceeds maxAssets=3

    assert.equal(maxInFlight, 3);
    assert.deepEqual(calls, ['a.png', 'b.png', 'c.png']);

    deferreds.get('a.png').resolve('data:image/png;base64,AAA');
    deferreds.get('b.png').reject(new Error('boom'));
    deferreds.get('c.png').resolve('data:image/png;base64,CCC');

    const results = await Promise.all([pA1, pA2, pB, pC, pD]);
    assert.deepEqual(results, [
      'data:image/png;base64,AAA',
      'data:image/png;base64,AAA',
      null,
      'data:image/png;base64,CCC',
      null,
    ]);

    // Sequential hit reuses cached promise without calling fetcher again
    assert.equal(await loader('a.png'), 'data:image/png;base64,AAA');
    assert.equal(calls.length, 3);
  });
});
