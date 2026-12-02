'use strict';

const BaseProvider = require('./base');
const { releaseDate, cached, detectAudio, parseEpNum, qualityFromText, catalogYear } = require('../utils');
const { CONFIG } = require('../config');

const K20_SOURCES = ['vsmov', 'kkphim'];
const K20_CATALOGS = {
  movie: ['vsmov-movie', 'vsmov-4k', 'kkphim-movie'],
  series: ['vsmov-series', 'kkphim-series']
};

function encodeNativeId(type, id) {
  return Buffer.from(JSON.stringify({ type, id }), 'utf8').toString('base64url');
}

function decodeNativeId(value) {
  try {
    const decoded = JSON.parse(Buffer.from(String(value || ''), 'base64url').toString('utf8'));
    if (!decoded || !['movie', 'series'].includes(decoded.type) || !decoded.id) return null;
    return { type: decoded.type, id: String(decoded.id) };
  } catch {
    return null;
  }
}

function episodeNumber(video, index) {
  return parseEpNum(video && video.title) || parseInt(video && video.episode, 10) || index + 1;
}

class K20Provider extends BaseProvider {
  get headers() {
    return {
      'User-Agent': CONFIG.userAgent,
      Referer: this.cfg.referer,
      Accept: 'application/json, text/plain, */*'
    };
  }

  catalogIds(type) {
    return K20_CATALOGS[type] || [];
  }

  normalizeMeta(meta, fallbackType) {
    const type = meta.type === 'series' ? 'series' : meta.type === 'movie' ? 'movie' : fallbackType;
    return {
      nativeId: String(meta.id || ''),
      slug: encodeNativeId(type, meta.id),
      type,
      name: meta.name,
      originalName: meta.name,
      year: catalogYear(meta),
      updatedAt: meta.updatedAt || meta.modified?.time,
      released: releaseDate(meta),
      poster: meta.poster,
      background: meta.background || meta.poster,
      description: meta.description || '',
      releaseInfo: meta.releaseInfo,
      imdbId: meta.imdb_id || meta.imdbId || meta.imdb?.id
    };
  }

  toMeta(item) {
    return {
      id: `${this.prefix}${item.slug}`,
      type: item.type,
      name: item.name,
      poster: item.poster,
      posterShape: 'poster',
      background: item.background,
      description: item.description,
      releaseInfo: item.releaseInfo || (item.year ? String(item.year) : undefined),
      updatedAt: item.updatedAt,
      released: item.released,
      year: item.year || undefined,
      imdb_id: item.imdbId || undefined
    };
  }

  async fetchCatalog(type, catalogId, extra = {}) {
    let suffix = '';
    const parts = [];
    if (extra.search) parts.push(`search=${encodeURIComponent(extra.search)}`);
    if (parseInt(extra.skip,10) > 0) parts.push(`skip=${parseInt(extra.skip,10)}`);
    if (extra.genre) parts.push(`genre=${encodeURIComponent(extra.genre)}`);
    suffix = (parts.length ? '/' + parts.join('&') : '') + '.json';

    const data = await this.request(`${this.cfg.apiUrl}/catalog/${type}/${catalogId}${suffix}`);
    if (!data || !Array.isArray(data.metas)) throw new Error('K20_UPSTREAM_UNAVAILABLE');
    return data.metas.filter(meta => meta && meta.id && !/^(nguonc|stp|clbpx):/.test(String(meta.id))).map((meta) => this.normalizeMeta(meta, type));
  }

  async searchType(query, type) {
    if (!query) return [];
    return (await cached(`k20:search:${type}:${query}`, 10 * 60 * 1000, async () => {
      const results = await Promise.allSettled(
        this.catalogIds(type).map((catalogId) => this.fetchCatalog(type, catalogId, { search: query }))
      );
      if (!results.some((result) => result.status === 'fulfilled')) throw new Error('K20_UPSTREAM_UNAVAILABLE');
      return this.mergeItems(results);
    })) || [];
  }

  async search(query) {
    if (!query) return [];
    const [movies, series] = await Promise.all([
      this.searchType(query, 'movie'),
      this.searchType(query, 'series')
    ]);
    return [...movies, ...series];
  }

  mergeItems(results) {
    const seen = new Set();
    const merged = [];
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const item of result.value || []) {
        const key = `${item.type}:${item.nativeId}`;
        if (!item.nativeId || seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }

  async listCatalog(kind, extra = {}) {
    const type = kind === 'series' || kind.endsWith('-series') ? 'series' : 'movie';
    if (this.catalogIds(type).includes(kind)) return (await this.fetchCatalog(type, kind, extra)).map(item => this.toMeta(item));
    if (!['movie','series'].includes(kind)) return [];
    if (extra.search) return (await this.searchType(extra.search, type)).map((item) => this.toMeta(item));

    const results = await Promise.allSettled(
      this.catalogIds(type).map((catalogId) => this.fetchCatalog(type, catalogId, extra))
    );
    if (!results.some((result) => result.status === 'fulfilled')) throw new Error('K20_UPSTREAM_UNAVAILABLE');
    return this.mergeItems(results).map((item) => this.toMeta(item));
  }

  async resolveStream({ title, year, type = 'movie', season = 1, episode = 1 } = {}) {
    const mediaType = type === 'series' ? 'series' : 'movie';
    const hits = await this.searchType(title, mediaType);
    const ranked = this.matchCandidates(hits, { title, year, type: mediaType, season });
    const targetYear = parseInt(year, 10);
    const yearMatch = targetYear
      ? hits.find((item) => item.year && Math.abs(parseInt(item.year, 10) - targetYear) <= 1)
      : null;
    const candidates = [...ranked];
    for (const fallback of [yearMatch, hits[0]]) {
      if (fallback && !candidates.some((item) => item.slug === fallback.slug)) candidates.push(fallback);
    }

    for (const candidate of candidates.slice(0, 3)) {
      const streams = await this.streamsFromSlug(candidate.slug, mediaType, season, episode);
      if (streams.length) return streams;
    }
    return [];
  }

  async detail(slug) {
    const native = decodeNativeId(slug);
    if (!native || /^(nguonc|stp|clbpx):/.test(native.id)) return null;
    return cached(`k20:detail:${native.type}:${native.id}`, 60 * 60 * 1000, async () => {
      const data = await this.request(
        `${this.cfg.apiUrl}/meta/${native.type}/${encodeURIComponent(native.id)}.json`
      );
      const meta = data && data.meta;
      if (!meta) return null;

      const nativeVideos = Array.isArray(meta.videos) ? meta.videos : [];
      const videos = nativeVideos.map((video, index) => {
        const ep = episodeNumber(video, index);
        const season = parseInt(video.season, 10) || 1;
        return {
          id: `${this.prefix}${slug}:${season}:${ep}`,
          title: video.title || `Tập ${ep}`,
          season,
          episode: ep,
          released: video.released
        };
      });

      return {
        slug,
        nativeId: native.id,
        name: meta.name,
        originalName: meta.name,
        year: catalogYear(meta),
      updatedAt: meta.updatedAt || meta.modified?.time,
      released: releaseDate(meta),
        type: native.type,
        quality: 'Auto',
        lang: '',
        poster: meta.poster,
        background: meta.background || meta.poster,
        description: meta.description || '',
        genres: meta.genres,
        runtime: meta.runtime,
        cast: meta.cast,
        director: meta.director,
        country: meta.country,
        imdbRating: meta.imdbRating,
        imdbId: meta.imdb_id || meta.imdbId,
        servers: [],
        videos: videos.length ? videos : undefined,
        nativeVideos
      };
    });
  }

  pickNativeVideo(detail, season, episode) {
    if (detail.type !== 'series') return detail.nativeId;
    if (!detail.nativeVideos.length) return null;
    const targetSeason = parseInt(season, 10) || 1;
    const targetEpisode = parseInt(episode, 10) || 1;

    let match = detail.nativeVideos.find((video, index) => {
      const videoSeason = parseInt(video.season, 10) || 1;
      return videoSeason === targetSeason && episodeNumber(video, index) === targetEpisode;
    });
    return match && match.id ? String(match.id) : null;
  }

  mapStream(stream, detail, episode) {
    if (!stream || !stream.url) return null;
    const label = `${stream.name || ''} ${stream.title || ''}`;
    const audio = detectAudio(label, 'Vietsub');
    const quality = qualityFromText(label, 'Auto');
    const behaviorHints = stream.behaviorHints ? { ...stream.behaviorHints } : { notWebReady: false };
    const mapped = {
      name: `K20 · ${detail.nativeId.split(':')[0].toUpperCase()}\n${quality} · ${audio}`,
      title: stream.title || (detail.type === 'series' ? `Tập ${episode}` : detail.name),
      url: stream.url,
      behaviorHints,
      subtitles: Array.isArray(stream.subtitles) ? stream.subtitles : undefined
    };
    Object.defineProperty(mapped, '_providerId', { value: this.id, enumerable: false });
    return mapped;
  }

  async streamsFromSlug(slug, type, season, episode) {
    const detail = await this.detail(slug);
    if (!detail) return [];
    const nativeVideoId = this.pickNativeVideo(detail, season, episode);
    if (!nativeVideoId) return [];

    const data = await this.request(
      `${this.cfg.apiUrl}/stream/${detail.type}/${encodeURIComponent(nativeVideoId)}.json`
    );
    return ((data && data.streams) || [])
      .map((stream) => this.mapStream(stream, detail, episode))
      .filter(Boolean);
  }
}

module.exports = {
  K20Provider,
  K20_SOURCES,
  encodeNativeId,
  decodeNativeId,
  episodeNumber
};
