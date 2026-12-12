'use strict';

const cache = new Map();
let igdbToken = null;
let igdbTokenExpiresAt = 0;

function sendJson(res, statusCode, payload, cacheControl = 'no-store') {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

async function fetchJson(url, options = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': 'PLAYSTATE/2.2', ...(options.headers || {}) };
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `Upstream returned ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function parseSteamSearch(data) {
  let items = Array.isArray(data.items) ? data.items : [];
  if (!items.length && typeof data.results_html === 'string') {
    const rows = data.results_html.split(/<a\b(?=[^>]*class="[^"]*search_result_row)/i).slice(1);
    items = rows.map(row => {
      const id = row.match(/data-ds-appid="(\d+)"/)?.[1] || row.match(/data-appid="(\d+)"/)?.[1];
      const name = row.match(/<span class="title">([\s\S]*?)<\/span>/i)?.[1]
        ?.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
      const image = row.match(/<img[^>]+src="([^"]+)"/i)?.[1];
      const release = row.match(/<div class="search_released">([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, '').trim();
      if (!id || !name) return null;
      return { id, name, type: 0, tiny_image: image || '', poster: image || '', release_date: release || '' };
    }).filter(Boolean);
  }
  const normalised = items.map(item => {
    const id = String(item.id ?? item.appid ?? item.app_id ?? '');
    return {
      id,
      name: String(item.name || item.title || ''),
      type: item.type ?? 0,
      tiny_image: item.tiny_image || item.logo || item.header_image || '',
      poster: item.poster || item.tiny_image || item.logo || '',
      release_date: item.release_date || '',
      review_summary: item.review_summary || ''
    };
  }).filter(item => /^\d+$/.test(item.id) && item.name && (item.type === 0 || item.type === 'app' || item.type === undefined));
  return { items: normalised, total: Number(data.total_count ?? data.total ?? normalised.length) || normalised.length };
}

async function getIgdbToken() {
  const id = process.env.IGDB_CLIENT_ID;
  const secret = process.env.IGDB_CLIENT_SECRET;
  if (!id || !secret) throw new Error('IGDB is not configured. Add IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in Vercel Project Settings → Environment Variables.');
  if (igdbToken && Date.now() < igdbTokenExpiresAt - 60000) return igdbToken;
  const params = new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'client_credentials' });
  const data = await fetchJson('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params
  });
  igdbToken = data.access_token;
  igdbTokenExpiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  return igdbToken;
}

async function igdbPost(endpoint, body) {
  const token = await getIgdbToken();
  return fetchJson(`https://api.igdb.com/v4/${endpoint}`, {
    method: 'POST',
    headers: {
      'Client-ID': process.env.IGDB_CLIENT_ID,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/plain'
    },
    body
  });
}

function githubConfig() {
  const { GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) return null;
  return {
    token: GITHUB_TOKEN,
    owner: GITHUB_OWNER,
    repo: GITHUB_REPO,
    branch: process.env.GITHUB_BRANCH || 'main',
    file: process.env.GITHUB_LIBRARY_PATH || 'data/library.json'
  };
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'PLAYSTATE/2.2'
  };
}

function githubContentsUrl(config) {
  const filePath = config.file.split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${filePath}?ref=${encodeURIComponent(config.branch)}`;
}

async function readGithubLibrary(config) {
  const response = await fetch(githubContentsUrl(config), { headers: githubHeaders(config.token), cache: 'no-store' });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 404) return { sha: null, library: { profile: { name: 'Anno Un', username: 'Asgardian476', description: 'Rise above, Go Beyond.' }, games: [] } };
  if (!response.ok) throw new Error(payload.message || `GitHub read failed (${response.status})`);
  if (!payload.content) throw new Error('The GitHub library file is empty or too large for the Contents API response. Keep library.json below 1 MB.');
  const decoded = Buffer.from(String(payload.content).replace(/\n/g, ''), 'base64').toString('utf8');
  const library = JSON.parse(decoded);
  if (!library || !Array.isArray(library.games)) throw new Error('The GitHub library JSON must contain a games array.');
  return { sha: payload.sha, library };
}

function normalTitle(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

async function handleApi(req, res, pathname, searchParams) {
  if (pathname === '/api/library') {
    const config = githubConfig();
    if (!config) return sendJson(res, 503, { error: 'Persistent JSON storage is not configured. Add the GitHub storage environment variables in Vercel.' });
    if (req.method === 'GET') {
      try {
        const { library, sha } = await readGithubLibrary(config);
        return sendJson(res, 200, { ...library, sha, storage: 'github-json' }, 'no-store');
      } catch (error) {
        return sendJson(res, 502, { error: `Could not load the PLAYSTATE JSON file: ${error.message}` });
      }
    }
    if (req.method === 'PUT') {
      const editKey = process.env.PLAYSTATE_EDIT_KEY;
      const suppliedKey = req.headers['x-playstate-edit-key'];
      if (!editKey || !suppliedKey || suppliedKey !== editKey) return sendJson(res, 401, { error: 'Editing is locked. Enter the correct PLAYSTATE edit key in Settings.' });
      let body = req.body;
      if (!body || typeof body !== 'object') {
        try {
          let raw = '';
          for await (const chunk of req) raw += chunk;
          body = JSON.parse(raw || '{}');
        } catch (_) { return sendJson(res, 400, { error: 'Invalid JSON request body.' }); }
      }
      const library = body.library;
      if (!library || !Array.isArray(library.games) || library.games.length > 2000) return sendJson(res, 400, { error: 'Library must contain a games array with no more than 2,000 entries.' });
      if (JSON.stringify(library).length > 900_000) return sendJson(res, 413, { error: 'The library JSON must stay below 900 KB because GitHub Contents API is intended for small files.' });
      try {
        const current = await readGithubLibrary(config);
        if (body.expectedSha !== undefined && body.expectedSha !== current.sha) return sendJson(res, 409, { error: 'The library changed elsewhere. Reload it before saving.', currentSha: current.sha });
        const url = githubContentsUrl(config).split('?')[0];
        const content = Buffer.from(JSON.stringify({
          profile: { name: 'Anno Un', username: 'Asgardian476', description: 'Rise above, Go Beyond.' },
          games: library.games,
          updatedAt: new Date().toISOString()
        }, null, 2)).toString('base64');
        const update = await fetch(url, {
          method: 'PUT',
          headers: { ...githubHeaders(config.token), 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'Update PLAYSTATE library', content, sha: current.sha || undefined, branch: config.branch })
        });
        const result = await update.json().catch(() => ({}));
        if (!update.ok) return sendJson(res, update.status === 409 || update.status === 422 ? 409 : 502, { error: result.message || `GitHub save failed (${update.status}).` });
        return sendJson(res, 200, { ok: true, sha: result.content?.sha || null, updatedAt: result.commit?.committer?.date || new Date().toISOString() });
      } catch (error) {
        return sendJson(res, 502, { error: `Could not save the PLAYSTATE JSON file: ${error.message}` });
      }
    }
    res.setHeader('Allow', 'GET, PUT');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      steamSearch: 'paginated',
      jsonStorageConfigured: Boolean(githubConfig()),
      editKeyConfigured: Boolean(process.env.PLAYSTATE_EDIT_KEY),
      igdbConfigured: Boolean(process.env.IGDB_CLIENT_ID && process.env.IGDB_CLIENT_SECRET)
    });
  }

  if (pathname === '/api/steam/search') {
    const query = (searchParams.get('q') || '').trim();
    const page = Math.max(0, Math.min(100, Number(searchParams.get('page')) || 0));
    if (query.length < 2) return sendJson(res, 400, { error: 'Enter at least two characters.' });
    if (query.length > 100) return sendJson(res, 400, { error: 'Search query is too long.' });
    const key = `steam:${query.toLowerCase()}:${page}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
      return sendJson(res, 200, cached.data, 's-maxage=300, stale-while-revalidate=600');
    }
    try {
      const start = page * 50;
      const params = new URLSearchParams({ term: query, start: String(start), count: '50', category1: '998', json: '1', l: 'english', cc: 'us' });
      let raw = await fetchJson(`https://store.steampowered.com/search/results/?${params}`);
      let parsed = parseSteamSearch(raw);
      if (!parsed.items.length && page === 0) {
        raw = await fetchJson(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&l=english&cc=us`);
        parsed = parseSteamSearch(raw);
      }
      const data = {
        items: parsed.items,
        total: parsed.total,
        start,
        hasMore: start + parsed.items.length < parsed.total,
        source: 'Steam Store'
      };
      cache.set(key, { at: Date.now(), data });
      return sendJson(res, 200, data, 's-maxage=300, stale-while-revalidate=600');
    } catch (error) {
      return sendJson(res, 502, { error: 'Steam search is temporarily unavailable.', details: String(error.message || error) });
    }
  }

  if (pathname === '/api/steam/details') {
    const id = (searchParams.get('id') || '').trim();
    if (!/^\d{1,12}$/.test(id)) return sendJson(res, 400, { error: 'Invalid Steam app ID.' });
    const key = `steam-details:${id}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < 60 * 60 * 1000) {
      return sendJson(res, 200, cached.data, 's-maxage=3600, stale-while-revalidate=7200');
    }
    try {
      const [details, reviews] = await Promise.allSettled([
        fetchJson(`https://store.steampowered.com/api/appdetails?appids=${id}&l=english&cc=us`),
        fetchJson(`https://api.steampowered.com/IUserReviewsService/GetAppReviews/v1/?input_json=${encodeURIComponent(JSON.stringify({ appid: Number(id), filter: 0, languages: ['all'], review_type: 0, purchase_type: 1, num_per_page: 1 }))}`)
      ]);
      const entry = details.status === 'fulfilled' ? details.value[id] : null;
      if (!entry?.success) return sendJson(res, 404, { error: 'No public Steam store details for this app.' });
      const data = {
        info: entry.data,
        reviews: reviews.status === 'fulfilled' ? (reviews.value.response?.query_summary || null) : null,
        source: 'Steam Store'
      };
      cache.set(key, { at: Date.now(), data });
      return sendJson(res, 200, data, 's-maxage=3600, stale-while-revalidate=7200');
    } catch (error) {
      return sendJson(res, 502, { error: 'Could not fetch Steam details.', details: String(error.message || error) });
    }
  }

  if (pathname === '/api/igdb/time') {
    const query = (searchParams.get('q') || '').trim();
    if (query.length < 2) return sendJson(res, 400, { error: 'Enter a game title.' });
    const key = `igdb:${query.toLowerCase()}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) {
      return sendJson(res, 200, cached.data, 's-maxage=86400, stale-while-revalidate=172800');
    }
    try {
      const escaped = query.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const matches = await igdbPost('games', `search "${escaped}"; fields id,name; limit 8;`);
      if (!Array.isArray(matches) || !matches.length) return sendJson(res, 404, { error: 'No IGDB match found.' });
      const exact = matches.find(game => normalTitle(game.name) === normalTitle(query)) || matches[0];
      const times = await igdbPost('game_time_to_beats', `fields hastily,normally,completely,count; where game_id = ${Number(exact.id)}; limit 1;`);
      const time = times?.[0];
      if (!time || (!time.hastily && !time.normally && !time.completely)) {
        return sendJson(res, 404, { error: `IGDB has no community playtime estimate for ${exact.name}.` }, 's-maxage=3600, stale-while-revalidate=7200');
      }
      const data = {
        game: exact.name,
        source: 'IGDB',
        sampleCount: Number(time.count) || 0,
        hastilyHours: time.hastily ? Number((time.hastily / 3600).toFixed(1)) : null,
        normallyHours: time.normally ? Number((time.normally / 3600).toFixed(1)) : null,
        completelyHours: time.completely ? Number((time.completely / 3600).toFixed(1)) : null
      };
      cache.set(key, { at: Date.now(), data });
      return sendJson(res, 200, data, 's-maxage=86400, stale-while-revalidate=172800');
    } catch (error) {
      const message = String(error.message || error);
      return sendJson(res, message.includes('not configured') ? 503 : 502, { error: message });
    }
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

module.exports = { handleApi };
