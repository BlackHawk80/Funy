'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { KKphimProvider } = require('../src/providers/kkphim');

const cfg = {
  id: 'kkphim',
  name: 'KKphim',
  prefix: 'kk_',
  apiUrl: 'https://phimapi.com',
  cdnImage: 'https://phimimg.com',
  referer: 'https://phimapi.com/',
  proxy: false
};

test('KKPhim movie catalog requests newest updates, not year-sorted pages', async () => {
  const provider = new KKphimProvider(cfg);
  let requestedUrl = '';
  provider.request = async (url) => {
    requestedUrl = url;
    return {
      status: true,
      data: {
        items: [{
          slug: 'new-title',
          name: 'Phim mới',
          type: 'single',
          year: 2026,
          modified: { time: '2026-12-01T10:00:00.000Z' },
          poster_url: 'https://phimimg.com/poster.webp'
        }]
      }
    };
  };

  const metas = await provider.listCatalog('phim-le');
  const url = new URL(requestedUrl);
  assert.equal(url.searchParams.get('sort_field'), 'modified.time');
  assert.equal(url.searchParams.get('sort_type'), 'desc');
  assert.equal(metas[0].id, 'kk_new-title');
});
