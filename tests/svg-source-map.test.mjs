import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  annotateSvgWithLineNumbers as annotateSvgDirect,
  isDangerousSmilAttributeName,
  isSafeSvgUri,
  sanitizeCssText,
  sanitizeSvgMarkup as sanitizeSvgDirect,
  stripCssComments,
} from '../src/svg-sanitize.mjs';
import {
  annotateSvgWithLineNumbers,
  buildSvgPreviewDocumentWithCsp,
  sanitizeSvgMarkup,
} from '../src/svg-source-map.mjs';

describe('svg-source-map', () => {
  it('annotates nested, multi-line, self-closing, and camelCase SVG tags with accurate 1-based lines', () => {
    const svg = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!-- <path id="ignored-comment" /> -->',
      '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">',
      '  <defs>',
      '    <linearGradient id="grad">',
      '      <stop offset="0%" stop-color="#fff" />',
      '    </linearGradient>',
      '    <clipPath id="clip">',
      '      <rect x="0" y="0" width="24" height="24" />',
      '    </clipPath>',
      '  </defs>',
      '  <g id="icon-layer">',
      '    <path',
      '      id="main-path"',
      '      d="M2 2 L22 22" />',
      '    <circle cx="12" cy="12" r="5" />',
      '    <polygon points="0,0 10,0 5,10" />',
      '    <text x="4" y="20">Hi</text>',
      '  </g>',
      '</svg>',
    ].join('\n');

    const annotated = annotateSvgWithLineNumbers(svg);

    assert.match(annotated, /<svg [^>]*data-ag-line="3" data-ag-end-line="20">/);
    assert.match(annotated, /<linearGradient id="grad" data-ag-line="5" data-ag-end-line="7">/);
    assert.match(annotated, /<clipPath id="clip" data-ag-line="8" data-ag-end-line="10">/);
    assert.match(annotated, /<g id="icon-layer" data-ag-line="12" data-ag-end-line="19">/);
    assert.match(annotated, /d="M2 2 L22 22"\s+data-ag-line="13" data-ag-end-line="15"\s*\/>/);
    assert.match(
      annotated,
      /<circle cx="12" cy="12" r="5"\s+data-ag-line="16" data-ag-end-line="16"\s*\/>/,
    );
    assert.match(
      annotated,
      /<polygon points="0,0 10,0 5,10"\s+data-ag-line="17" data-ag-end-line="17"\s*\/>/,
    );
    assert.match(
      annotated,
      /<text x="4" y="20" data-ag-line="18" data-ag-end-line="18">Hi<\/text>/,
    );
    assert.ok(annotated.includes('<!-- <path id="ignored-comment" /> -->'));
  });

  it('strips active XSS vectors while preserving safe internal #id references and line attributes', () => {
    const malicious = [
      '<?xml-stylesheet type="text/xsl" href="https://evil.test/x.xsl"?>',
      '<!DOCTYPE svg [<!ENTITY xxe "bad">]>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">',
      '  <style>',
      '    @import url("https://evil.test/steal.css");',
      '    .ok { fill: url(#grad1); }',
      '    .bad { background: url(https://evil.test/track.png); width: expression(alert(1)); }',
      '  </style>',
      '  <script>alert("xss1")</script>',
      '  <svg:script>alert("xss2")</svg:script>',
      '  <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></body></foreignObject>',
      '  <iframe src="https://evil.test"></iframe>',
      '  <defs><linearGradient id="grad1"><stop offset="0%" stop-color="red"/></linearGradient></defs>',
      '  <a href="javascript:alert(1)" xlink:href="data:text/html,<script>1</script>">',
      '    <rect id="safe-rect" x="0" y="0" width="10" height="10" onclick="alert(1)" style="fill:url(#grad1);background:url(https://evil.test/a)" />',
      '  </a>',
      '  <use href="#safe-rect" />',
      '  <use href="https://evil.test/icon.svg#x" />',
      '  <set attributeName="href" to="javascript:alert(1)" />',
      '  <animate attributeName="onmouseover" to="alert(1)" />',
      '</svg>',
    ].join('\n');

    const annotated = annotateSvgWithLineNumbers(malicious);
    const sanitized = sanitizeSvgMarkup(annotated);

    assert.ok(!sanitized.includes('<?xml-stylesheet'));
    assert.ok(!sanitized.includes('<!DOCTYPE'));
    assert.ok(!sanitized.includes('onload='));
    assert.ok(!sanitized.includes('onclick='));
    assert.ok(!sanitized.includes('onerror='));
    assert.ok(!sanitized.toLowerCase().includes('<script'));
    assert.ok(!sanitized.toLowerCase().includes('<svg:script'));
    assert.ok(!sanitized.toLowerCase().includes('<foreignobject'));
    assert.ok(!sanitized.toLowerCase().includes('<iframe'));
    assert.ok(!sanitized.includes('javascript:'));
    assert.ok(!sanitized.includes('data:text/html'));
    assert.ok(!sanitized.includes('@import'));
    assert.ok(!sanitized.includes('https://evil.test'));
    assert.ok(!sanitized.includes('expression('));
    assert.ok(!sanitized.includes('<set '));
    assert.ok(!sanitized.includes('<animate '));

    // Safe internal fragment references and original line annotations remain intact.
    assert.ok(sanitized.includes('url(#grad1)'));
    assert.ok(sanitized.includes('href="#safe-rect"'));
    assert.match(sanitized, /<rect id="safe-rect" [^>]*data-ag-line="15" data-ag-end-line="15"/);
  });

  it('builds an interactive preview document with exact SHA-256 CSP and SVG picker script', () => {
    const svg = '<svg viewBox="0 0 24 24"><g id="g1"><path d="M0 0h24v24H0z"/></g></svg>';
    const { html, csp } = buildSvgPreviewDocumentWithCsp(svg, { filePath: 'assets/logo.svg' });

    const scriptMatch = html.match(/<script data-devflow-picker="true">([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'picker script must be embedded');
    const expectedHash = createHash('sha256').update(scriptMatch[1], 'utf-8').digest('base64');

    assert.ok(csp.startsWith("sandbox allow-scripts; default-src 'none';"));
    assert.ok(csp.includes(`'sha256-${expectedHash}'`));
    assert.ok(
      html.includes(
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${expectedHash}';" />`,
      ),
    );
    assert.ok(html.includes('var FILE_PATH = "assets/logo.svg"'));
    assert.ok(html.includes('devflow-component-picked'));
    assert.ok(html.includes('devflow-svg-view'));
    assert.ok(html.includes('devflow-svg-pick-ancestor'));
    assert.ok(html.includes('computedStyles'));
    assert.ok(html.includes('boundingBox'));
    assert.ok(html.includes('ev.shiftKey'));
    assert.ok(html.includes("getAttribute('class')"));
    assert.match(html, /<path d="M0 0h24v24H0z" data-ag-line="1" data-ag-end-line="1"\s*\/>/);
  });

  it('exports pure-JS sanitize helpers directly from src/svg-sanitize.mjs', () => {
    const raw = '<svg viewBox="0 0 10 10"><path onclick="x()" d="M0 0L10 10"/></svg>';
    assert.equal(annotateSvgDirect(raw), annotateSvgWithLineNumbers(raw));
    assert.equal(sanitizeSvgDirect(raw), sanitizeSvgMarkup(raw));
    assert.equal(isSafeSvgUri('#grad'), true);
    assert.equal(isSafeSvgUri('data:image/png;base64,AAAA'), true);
    assert.equal(isSafeSvgUri('javascript:alert(1)'), false);
    assert.equal(isSafeSvgUri('https://evil.test/x.svg#a'), false);
    assert.ok(
      sanitizeCssText('fill:url(#g); background:url(https://evil.test/x)').includes('url(#g)'),
    );
    assert.ok(
      !sanitizeCssText('fill:url(#g); background:url(https://evil.test/x)').includes('evil.test'),
    );
  });

  it('strips CSS comments before sanitizing so obfuscated rules and fusion attacks are blocked', () => {
    assert.equal(
      stripCssComments('a { content: "/* literal */"; /* drop */ color: red; }'),
      'a { content: "/* literal */";  color: red; }',
    );
    assert.equal(stripCssComments('a { color: red; /* unclosed'), 'a { color: red; ');
    assert.equal(stripCssComments('x: //*c*/*y'), 'x: / *y');

    const payloads = [
      '@/**/import url("https://evil.test/a.css");',
      '@im/**/port "https://evil.test/b.css";',
      '@import\n "https://evil.test/c.css";',
      'a { width: ex/**/pression(alert(1)); }',
      'a { width: expression/*x*/(alert(1)); }',
      'a { -moz-binding/*x*/: url(x); }',
      'a { background: java/**/script:alert(1); }',
      'a { background: u/**/rl(https://evil.test/a.png); }',
      'a { background: url/*x*/(https://evil.test/b.png); }',
      'a { background: url(/*x*/https://evil.test/c.png); }',
      'a { background: url(/*https://evil.test',
      'a { background: url("https://evil.test/a)b.png"); }',
      'a { --x: //*c*/*; content: "*/; background: url(https://evil.test/fuse.png) /*"; }',
    ];
    for (const css of payloads) {
      const cleaned = sanitizeCssText(css);
      assert.ok(!/@import/i.test(cleaned), `expected @import removed in: ${cleaned}`);
      assert.ok(!/evil\.test/i.test(cleaned), `expected evil.test removed in: ${cleaned}`);
      assert.ok(!/expression\s*\(/i.test(cleaned), `expected expression blocked in: ${cleaned}`);
      assert.ok(!/-moz-binding\s*:/i.test(cleaned), `expected -moz-binding blocked in: ${cleaned}`);
      assert.ok(
        !/(?:java|vb)script\s*:/i.test(cleaned),
        `expected script scheme blocked in: ${cleaned}`,
      );
    }

    const entityStyleSvg =
      '<svg viewBox="0 0 10 10"><rect style="background: u&#47;**&#47;rl(https://evil.test/e.png); fill:url(#ok)" /></svg>';
    const sanitizedSvg = sanitizeSvgMarkup(entityStyleSvg);
    assert.ok(!sanitizedSvg.includes('evil.test'));
    assert.ok(sanitizedSvg.includes('url(#ok)'));
  });

  it('detects dangerous SMIL attributeName targets including entity-encoded and padded forms', () => {
    const blocked = [
      'href',
      'xlink:href',
      'src',
      'srcset',
      'action',
      'formaction',
      'poster',
      'data',
      'onclick',
      'onmouseover',
      'onbegin',
      '&#104;ref',
      '  x\tlink:h\nref  ',
    ];
    for (const name of blocked) {
      assert.equal(isDangerousSmilAttributeName(name), true, `should block ${name}`);
    }
    assert.equal(isDangerousSmilAttributeName('opacity'), false);
    assert.equal(isDangerousSmilAttributeName('transform'), false);
  });
});
