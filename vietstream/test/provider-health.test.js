'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { K20Provider } = require('../src/providers/k20');
const { PROVIDERS } = require('../src/config');
const { buildManifest, CATALOG_DEFS } = require('../src/manifest');

test('K20 keeps results from a healthy catalog when another catalog is unavailable', async () => {
  const provider = new K20Provider(PROVIDERS.k20);
  provider.fetchCatalog = async (_type, catalogId) => {
    if (catalogId === 'vsmov-movie') {
      return [{ nativeId: 'movie-1', type: 'movie', name: 'Healthy source', slug: 'slug-1' }];
    }
    throw new Error('upstream unavailable');
  };
  const items = await provider.listCatalog('movie');
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'Healthy source');
});

test('Tophim is not advertised as a browse catalog until listCatalog is implemented', () => {
  assert.deepEqual(CATALOG_DEFS.tophim, []);
  const manifest = buildManifest('https://example.test');
  assert.equal(manifest.catalogs.some(c => c.id.startsWith('tophim-')), false);
});

test('all enabled K20 catalog IDs have a provider catalog mapping', () => {
  const ids = CATALOG_DEFS.k20.map(c => c.id.replace(/^k20-/, ''));
  for (const id of ids) {
    assert.ok(['vsmov-movie', 'vsmov-series', 'vsmov-4k', 'kkphim-movie', 'kkphim-series'].includes(id));
  }
});
