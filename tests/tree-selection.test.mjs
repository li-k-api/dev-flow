import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dropCoveredItems, flattenVisibleNodes, rangeBetween } from '../src/tree-selection.mjs';

const tree = [
  {
    path: 'scripts',
    type: 'dir',
    children: [
      { path: 'scripts/dev', type: 'dir' },
      { path: 'scripts/a.sh', type: 'file' },
    ],
  },
  { path: 'README.md', type: 'file' },
];

const paths = (nodes) => nodes.map((n) => n.path);

describe('tree-selection helpers', () => {
  it('lists only rows inside open folders, in screen order', () => {
    assert.deepEqual(paths(flattenVisibleNodes(tree, new Set(), {})), ['scripts', 'README.md']);
    assert.deepEqual(paths(flattenVisibleNodes(tree, new Set(['scripts']), {})), [
      'scripts',
      'scripts/dev',
      'scripts/a.sh',
      'README.md',
    ]);
    assert.deepEqual(flattenVisibleNodes(null, new Set(), {}), []);
  });

  it('prefers lazily loaded children over the preloaded ones', () => {
    const loaded = {
      scripts: [{ path: 'scripts/b.sh', type: 'file' }],
      'scripts/dev': [{ path: 'scripts/dev/x.sh', type: 'file' }],
    };
    assert.deepEqual(paths(flattenVisibleNodes(tree, new Set(['scripts']), loaded)), [
      'scripts',
      'scripts/b.sh',
      'README.md',
    ]);
    // An open folder whose cached children are empty shows nothing below it.
    assert.deepEqual(paths(flattenVisibleNodes(tree, new Set(['scripts']), { scripts: [] })), [
      'scripts',
      'README.md',
    ]);
  });

  it('selects the range between anchor and target in either direction', () => {
    const order = ['a', 'b', 'c', 'd'];
    assert.deepEqual(rangeBetween(order, 'b', 'd'), ['b', 'c', 'd']);
    assert.deepEqual(rangeBetween(order, 'd', 'b'), ['b', 'c', 'd']);
    assert.deepEqual(rangeBetween(order, 'c', 'c'), ['c']);
  });

  it('falls back to the target alone without a visible anchor', () => {
    assert.deepEqual(rangeBetween(['a', 'b'], null, 'b'), ['b']);
    assert.deepEqual(rangeBetween(['a', 'b'], 'gone', 'a'), ['a']);
    assert.deepEqual(rangeBetween(['a', 'b'], 'a', 'gone'), []);
  });

  it('drops items already covered by a selected folder', () => {
    const items = [
      { path: 'scripts', type: 'dir' },
      { path: 'scripts/a.sh', type: 'file' },
      { path: 'scripts-old/b.sh', type: 'file' },
      { path: 'README.md', type: 'file' },
    ];
    assert.deepEqual(paths(dropCoveredItems(items)), ['scripts', 'scripts-old/b.sh', 'README.md']);
    const files = items.slice(1);
    assert.equal(dropCoveredItems(files), files);
  });
});
