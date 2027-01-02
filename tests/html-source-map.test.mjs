import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  annotateHtmlWithLineNumbers,
  buildHtmlPreviewDocument,
  handlePreviewAnchorInteraction,
  isBlockedHtmlPreviewElement,
  isUnsafeHtmlPreviewUri,
  sanitizeAndScopeHtmlCss,
} from '../src/html-source-map.mjs';

describe('html-source-map', () => {
  it('annotates nested, multi-line, and void HTML tags with accurate 1-based start and end lines', () => {
    const html = [
      '<!DOCTYPE html>',
      '<html lang="ko">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <title>Sample</title>',
      '  </head>',
      '  <body>',
      '    <!-- <div class="ignored-comment"></div> -->',
      '    <main class="container">',
      '      <button',
      '        id="save-btn"',
      '        data-hint="a > b"',
      '        class="btn">',
      '        저장',
      '      </button>',
      '      <img src="logo.png" alt="Logo">',
      '    </main>',
      '  </body>',
      '</html>',
    ].join('\n');

    const annotated = annotateHtmlWithLineNumbers(html);

    assert.match(annotated, /<html lang="ko" data-ag-line="2" data-ag-end-line="19">/);
    assert.match(annotated, /<head data-ag-line="3" data-ag-end-line="6">/);
    assert.match(
      annotated,
      /<meta charset="UTF-8" {2}data-ag-line="4" data-ag-end-line="4"\/>|<meta charset="UTF-8" data-ag-line="4" data-ag-end-line="4" \/>/,
    );
    assert.match(annotated, /<main class="container" data-ag-line="9" data-ag-end-line="17">/);
    assert.match(annotated, /class="btn" data-ag-line="10" data-ag-end-line="15">/);
    assert.match(
      annotated,
      /<img src="logo.png" alt="Logo" data-ag-line="16" data-ag-end-line="16">/,
    );
    assert.ok(annotated.includes('<!-- <div class="ignored-comment"></div> -->'));
  });

  it('ignores tag-like strings inside <script> and <style> blocks', () => {
    const html = [
      '<html>',
      '  <head>',
      '    <style>',
      '      /* <div class="fake-in-style"> */',
      '      .box > span { color: red; }',
      '    </style>',
      '  </head>',
      '  <body>',
      '    <script>',
      '      const tmpl = "<section id=\\"fake\\">hello</section>";',
      '      if (a < b && c > d) console.log(tmpl);',
      '    </script>',
      '    <footer>End</footer>',
      '  </body>',
      '</html>',
    ].join('\n');

    const annotated = annotateHtmlWithLineNumbers(html);
    assert.match(annotated, /<style data-ag-line="3" data-ag-end-line="6">/);
    assert.match(annotated, /<script data-ag-line="9" data-ag-end-line="12">/);
    assert.match(annotated, /<footer data-ag-line="13" data-ag-end-line="13">End<\/footer>/);
    assert.ok(!annotated.includes('fake" data-ag-line'));
    assert.ok(!annotated.includes('fake-in-style" data-ag-line'));
  });

  it('builds a preview document with <base> and Component Picker script injected', () => {
    const html =
      '<!doctype html><html><head><title>Demo</title></head><body><button id="go">Go</button></body></html>';
    const doc = buildHtmlPreviewDocument(html, {
      filePath: 'pages/demo.html',
      baseHref: '/api/files/raw/abc/pages/',
    });

    assert.match(doc, /<base href="\/api\/files\/raw\/abc\/pages\/" \/>/);
    const baseIdx = doc.indexOf('<base href="');
    const bootIdx = doc.indexOf('data-devflow-boot="true"');
    const headCloseIdx = doc.indexOf('</head>');
    assert.ok(baseIdx !== -1 && bootIdx > baseIdx && bootIdx < headCloseIdx);
    assert.match(doc, /devflow-preview-boot/);
    assert.match(doc, /<button id="go" data-ag-line="1" data-ag-end-line="1">Go<\/button>/);
    assert.match(doc, /data-devflow-picker="true"/);
    assert.match(doc, /var FILE_PATH = "pages\/demo\.html"/);
    assert.match(doc, /devflow-component-picked/);
    assert.match(doc, /devflow-find/);
    assert.match(doc, /devflow-find-clear/);
    assert.match(doc, /devflow-find-open/);
    assert.match(doc, /devflow-find-result/);
    assert.match(doc, /computedStyles/);
    assert.match(doc, /boundingBox/);
    assert.match(doc, /ev\.shiftKey/);
    assert.match(doc, /addEventListener\('auxclick'/);
  });

  it('scopes document selectors and sanitizes CSS for Shadow DOM HTML previews', () => {
    const css = [
      '@import url("https://evil.test/font.css");',
      ':root { --body-bg: #fff; }',
      'html, body.dark { margin: 0; color: #111; }',
      '.body #html .html-content .my-body { content: "body html :root"; }',
      'body::before { content: ""; }',
      '@media (min-width: 600px) {',
      '  html { font-size: 16px; }',
      '  body { padding: 12px; background-image: url(./bg.png); }',
      '}',
      '@keyframes fade { from { opacity: 0; } to { opacity: 1; } }',
      '.bad { width: expression(alert(1)); -moz-binding: url(x); background: url(https://evil.test/a.png); mask: url(#m); }',
      '.data { background: url(data:image/png;base64,iVBORw0KGgo=); }',
    ].join('\n');

    const scopedDropRel = sanitizeAndScopeHtmlCss(css, { keepRelativeUrls: false });
    assert.ok(!scopedDropRel.includes('@import'));
    assert.ok(scopedDropRel.includes(':host { --body-bg: #fff; }'));
    assert.ok(scopedDropRel.includes('#__devflow_html_root__, #__devflow_html_body__.dark {'));
    assert.ok(
      scopedDropRel.includes('.body #html .html-content .my-body { content: "body html :root"; }'),
    );
    assert.ok(scopedDropRel.includes('#__devflow_html_body__::before {'));
    assert.ok(scopedDropRel.includes('#__devflow_html_root__ { font-size: 16px; }'));
    assert.ok(
      scopedDropRel.includes('#__devflow_html_body__ { padding: 12px; background-image: none; }'),
    );
    assert.ok(
      scopedDropRel.includes('@keyframes fade { from { opacity: 0; } to { opacity: 1; } }'),
    );
    assert.ok(!scopedDropRel.includes('expression('));
    assert.ok(!scopedDropRel.includes('-moz-binding:'));
    assert.ok(!scopedDropRel.includes('https://evil.test'));
    assert.ok(scopedDropRel.includes('url(#m)'));
    assert.ok(scopedDropRel.includes('data:image/png;base64,iVBORw0KGgo='));

    const scopedKeepRel = sanitizeAndScopeHtmlCss(css, { keepRelativeUrls: true });
    assert.ok(scopedKeepRel.includes('url(./bg.png)'));
    assert.ok(!scopedKeepRel.includes('https://evil.test'));
  });

  it('strips CSS comments upfront in sanitizeAndScopeHtmlCss to defeat obfuscated bypasses', () => {
    const css = [
      '@/**/import url("https://evil.test/a.css");',
      '@im/**/port "https://evil.test/b.css";',
      '@import\n "https://evil.test/c.css";',
      '@/**/media (min-width: 600px) { body { color: red; } }',
      '.x { content: "/* keep */"; width: ex/**/pression(alert(1)); background: u/**/rl(https://evil.test/d.png); }',
      '.y { background: url("https://evil.test/a)b.png"); -moz-binding/*c*/: url(x); }',
      '.z { --x: //*c*/*; content: "*/; background: url(https://evil.test/fuse.png) /*"; }',
    ].join('\n');

    const scoped = sanitizeAndScopeHtmlCss(css, { keepRelativeUrls: false });
    assert.ok(!/@import/i.test(scoped));
    assert.ok(!/evil\.test/i.test(scoped));
    assert.ok(!/expression\s*\(/i.test(scoped));
    assert.ok(!/-moz-binding\s*:/i.test(scoped));
    assert.ok(scoped.includes('content: "/* keep */"'));
    assert.ok(scoped.includes('#__devflow_html_body__ { color: red; }'));
  });

  it('blocks SMIL dangerous targets, unsafe URIs, and preview link auxclick/click navigation', () => {
    assert.equal(isBlockedHtmlPreviewElement('script'), true);
    assert.equal(isBlockedHtmlPreviewElement('handler'), true);
    assert.equal(isBlockedHtmlPreviewElement('listener'), true);
    assert.equal(
      isBlockedHtmlPreviewElement('set', [{ name: 'attributeName', value: 'href' }]),
      true,
    );
    assert.equal(
      isBlockedHtmlPreviewElement('animate', [{ name: 'attributeName', value: 'xlink:href' }]),
      true,
    );
    assert.equal(
      isBlockedHtmlPreviewElement('animateTransform', [
        { name: 'attributeName', value: 'onbegin' },
      ]),
      true,
    );
    assert.equal(
      isBlockedHtmlPreviewElement('animateMotion', [{ name: 'attributeName', value: '&#115;rc' }]),
      true,
    );
    assert.equal(
      isBlockedHtmlPreviewElement('animate', [{ name: 'attributeName', value: 'opacity' }]),
      false,
    );
    assert.equal(
      isBlockedHtmlPreviewElement('animateTransform', [
        { name: 'attributeName', value: 'transform' },
      ]),
      false,
    );

    assert.equal(isUnsafeHtmlPreviewUri('java&#x09;script:alert(1)'), true);
    assert.equal(isUnsafeHtmlPreviewUri('data:text/html,<script>1</script>'), true);
    assert.equal(isUnsafeHtmlPreviewUri('data:image/svg+xml,<svg onload=1>'), true);
    assert.equal(isUnsafeHtmlPreviewUri('https://example.com/doc'), false);

    const makeAnchor = (attrs) => ({
      getAttribute: (name) => attrs[name] ?? null,
    });
    const makeContainer = (anchor) => ({
      contains: (node) => node === anchor,
    });

    const link = makeAnchor({ href: 'https://example.com' });
    const container = makeContainer(link);
    let prevented = 0;
    let stopped = 0;
    let scrolledTo = null;
    const makeEv = (type, target) => ({
      type,
      target: { closest: () => target },
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
    });

    assert.equal(
      handlePreviewAnchorInteraction(makeEv('auxclick', link), container, {
        pickerEnabled: false,
      }),
      true,
    );
    assert.equal(prevented, 1);

    assert.equal(
      handlePreviewAnchorInteraction(makeEv('auxclick', null), container, {
        pickerEnabled: true,
      }),
      true,
    );
    assert.equal(prevented, 2);
    assert.equal(stopped, 1);

    assert.equal(
      handlePreviewAnchorInteraction(makeEv('click', link), container, {
        pickerEnabled: false,
      }),
      true,
    );
    assert.equal(prevented, 3);

    const hashLink = makeAnchor({ href: '#section-1' });
    assert.equal(
      handlePreviewAnchorInteraction(makeEv('click', hashLink), makeContainer(hashLink), {
        pickerEnabled: false,
        onScrollToId: (id) => {
          scrolledTo = id;
        },
      }),
      true,
    );
    assert.equal(scrolledTo, 'section-1');

    const badHashLink = makeAnchor({ href: '#%ZZ' });
    assert.equal(
      handlePreviewAnchorInteraction(makeEv('click', badHashLink), makeContainer(badHashLink), {
        pickerEnabled: false,
        onScrollToId: (id) => {
          scrolledTo = id;
        },
      }),
      true,
    );
    assert.equal(scrolledTo, '%ZZ');
  });
});
