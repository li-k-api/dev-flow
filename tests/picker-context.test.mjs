import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterConciseComputedStyles,
  formatPickedElementPrompt,
  formatPickedElementsBundlePrompt,
} from '../src/picker-context.mjs';

describe('picker-context helpers', () => {
  it('filters HTML and SVG computed styles down to concise non-default properties', () => {
    const htmlStyles = filterConciseComputedStyles(
      {
        display: 'flex',
        position: 'static',
        'flex-direction': 'row',
        'justify-content': 'space-between',
        'align-items': 'center',
        gap: '8px',
        padding: '0px',
        margin: '0px 0px 0px 0px',
        color: 'rgb(17, 24, 39)',
        'background-color': 'rgba(0, 0, 0, 0)',
        'font-family': '"Pretendard Variable", -apple-system, sans-serif',
        'font-size': '14px',
        'font-weight': '600',
        'line-height': 'normal',
        'text-align': 'start',
        border: '0px none rgb(0, 0, 0)',
        'border-radius': '6px',
        opacity: '1',
      },
      'html',
    );
    assert.deepEqual(htmlStyles, {
      display: 'flex',
      'justify-content': 'space-between',
      'align-items': 'center',
      gap: '8px',
      color: 'rgb(17, 24, 39)',
      'font-family': 'Pretendard Variable',
      'font-size': '14px',
      'font-weight': '600',
      'border-radius': '6px',
    });

    const svgStyles = filterConciseComputedStyles(
      {
        fill: 'rgb(37, 99, 235)',
        stroke: 'none',
        'stroke-width': '1px',
        opacity: '0.8',
        'font-size': '12px',
        'font-weight': '400',
      },
      'svg',
    );
    assert.deepEqual(svgStyles, {
      fill: 'rgb(37, 99, 235)',
      opacity: '0.8',
      'font-size': '12px',
    });
  });

  it('formats single element prompt with styles, size, memo, and capture URI', () => {
    const prompt = formatPickedElementPrompt(
      {
        component: {
          kind: 'html',
          filePath: 'web/index.html',
          startLine: 12,
          endLine: 15,
          tagName: 'button',
          id: 'save',
          classes: ['btn', 'primary'],
          selector: 'button#save',
          textPreview: '저장하기',
          boundingBox: { width: 120, height: 36 },
          computedStyles: { display: 'flex', color: 'rgb(255, 255, 255)' },
        },
        note: '여백을 넓혀주세요',
      },
      { rootPath: '/repo/app', captureUri: 'devflow://captures/abc.png' },
    );

    assert.match(prompt, /\[HTML Component\] \/repo\/app\/web\/index\.html:L12-L15/);
    assert.match(
      prompt,
      /- Element: <button id="save" class="btn primary"> \(selector: button#save\)/,
    );
    assert.match(prompt, /- Size: 120×36px/);
    assert.match(prompt, /- Text: "저장하기"/);
    assert.match(prompt, /- Computed style: display: flex; color: rgb\(255, 255, 255\)/);
    assert.match(prompt, /- 수정 메모: 여백을 넓혀주세요/);
    assert.match(prompt, /- 캡처 리소스: devflow:\/\/captures\/abc\.png/);
  });

  it('formats multi-element bundle prompt with index-aligned capture URIs', () => {
    const entries = [
      {
        component: {
          kind: 'svg',
          filePath: 'assets/logo.svg',
          startLine: 3,
          endLine: 3,
          tagName: 'path',
          selector: 'svg > path:nth-of-type(1)',
          computedStyles: { fill: '#2563eb' },
        },
        note: '색상을 더 진하게',
      },
      {
        component: {
          kind: 'svg',
          filePath: 'assets/logo.svg',
          startLine: 4,
          endLine: 4,
          tagName: 'circle',
          selector: 'svg > circle',
        },
        note: '',
      },
    ];

    const prompt = formatPickedElementsBundlePrompt(entries, {
      rootPath: '/repo',
      sharedNote: '다크 모드 대비 개선',
      captureUris: [null, 'devflow://captures/second.png'],
    });

    assert.match(prompt, /선택한 요소 2개를 수정해 주세요/);
    assert.match(prompt, /\[공통 요청\]\n다크 모드 대비 개선/);

    const [firstSection, secondSection] = prompt.split('### 요소 2');
    assert.match(firstSection, /색상을 더 진하게/);
    assert.equal(firstSection.includes('devflow://captures/second.png'), false);
    assert.match(secondSection, /\[SVG Element\] \/repo\/assets\/logo\.svg:L4/);
    assert.match(secondSection, /- 캡처 리소스: devflow:\/\/captures\/second\.png/);
  });
});
