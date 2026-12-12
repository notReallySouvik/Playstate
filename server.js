'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { handleApi: handleSharedApi } = require('./lib/api');

const ROOT = __dirname;
// Load optional local .env values without requiring an extra dependency.
// Existing shell environment variables always take precedence.
try {
  const envFile = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  for (const line of envFile.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const PORT = Number(process.env.PORT) || 5174;
const cache = new Map();
let igdbToken = null;
let igdbTokenExpiresAt = 0;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(body);
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {headers:{'Accept':'application/json','User-Agent':'PLAYSTATE/2.0',...(options.headers||{})}, ...options});
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data?.error || data?.message || `Upstream returned ${response.status}`);
  return data;
}

function parseSteamSearch(data) {
  let items = Array.isArray(data.items) ? data.items : [];
  if (!items.length && typeof data.results_html === 'string') {
    const html = data.results_html;
    const rows = html.split(/<a\b(?=[^>]*class="[^"]*search_result_row)/i).slice(1);
    items = rows.map(row => {
      const id = row.match(/data-ds-appid="(\d+)"/)?.[1] || row.match(/data-appid="(\d+)"/)?.[1];
      const name = row.match(/<span class="title">([\s\S]*?)<\/span>/i)?.[1]?.replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/&#39;/g,"'").trim();
      const image = row.match(/<img[^>]+src="([^"]+)"/i)?.[1];
      const release = row.match(/<div class="search_released">([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g,'').trim();
      if (!id || !name) return null;
      return {id,name,type:0,tiny_image:image||'',poster:image||'',release_date:release||''};
    }).filter(Boolean);
  }
  const normalised = items.map(item => {
    const id = String(item.id ?? item.appid ?? item.app_id ?? '');
    return {id,name:String(item.name || item.title || ''),type:item.type ?? 0,tiny_image:item.tiny_image || item.logo || item.header_image || '',poster:item.poster || item.tiny_image || item.logo || '',release_date:item.release_date || '',review_summary:item.review_summary || ''};
  }).filter(x => /^\d+$/.test(x.id) && x.name && (x.type === 0 || x.type === 'app' || x.type === undefined));
  return {items:normalised,total:Number(data.total_count ?? data.total ?? normalised.length),start:Number(data.start)||0};
}

async function getIgdbToken() {
  const id = process.env.IGDB_CLIENT_ID;
  const secret = process.env.IGDB_CLIENT_SECRET;
  if (!id || !secret) throw new Error('IGDB is not configured. Set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET to enable optional runtime estimates.');
  if (igdbToken && Date.now() < igdbTokenExpiresAt - 60000) return igdbToken;
  const params = new URLSearchParams({client_id:id,client_secret:secret,grant_type:'client_credentials'});
  const data = await fetchJson(`https://id.twitch.tv/oauth2/token?${params}`, {method:'POST'});
  igdbToken = data.access_token;
  igdbTokenExpiresAt = Date.now() + (Number(data.expires_in)||3600)*1000;
  return igdbToken;
}

async function igdbPost(endpoint, body) {
  const token = await getIgdbToken();
  return fetchJson(`https://api.igdb.com/v4/${endpoint}`, {method:'POST',headers:{'Client-ID':process.env.IGDB_CLIENT_ID,'Authorization':`Bearer ${token}`,'Content-Type':'text/plain'},body});
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/health') {
    return sendJson(res,200,{ok:true,steamSearch:'paginated',igdbConfigured:Boolean(process.env.IGDB_CLIENT_ID && process.env.IGDB_CLIENT_SECRET)});
  }

  if (url.pathname === '/api/steam/search') {
    const q=(url.searchParams.get('q')||'').trim();
    const page=Math.max(0,Math.min(100,Number(url.searchParams.get('page'))||0));
    if(q.length<2) return sendJson(res,400,{error:'Enter at least two characters.'});
    if(q.length>100) return sendJson(res,400,{error:'Search query is too long.'});
    const key=`steam:${q.toLowerCase()}:${page}`;
    if(cache.has(key) && Date.now()-cache.get(key).at<5*60*1000) return sendJson(res,200,cache.get(key).data);
    try {
      const start=page*50;
      const params=new URLSearchParams({term:q,start:String(start),count:'50',category1:'998',json:'1',l:'english',cc:'us'});
      let raw=await fetchJson(`https://store.steampowered.com/search/results/?${params}`);
      let parsed=parseSteamSearch(raw);
      // The legacy autocomplete endpoint is a fallback only, never the primary search path.
      if(!parsed.items.length && page===0) {
        raw=await fetchJson(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&l=english&cc=us`);
        parsed=parseSteamSearch(raw);
      }
      const items=parsed.items;
      const total=parsed.total || items.length;
      const data={items,total,start,hasMore:start+items.length<total,source:'Steam Store'};
      cache.set(key,{at:Date.now(),data});
      return sendJson(res,200,data);
    } catch(error) {
      return sendJson(res,502,{error:'Steam search is temporarily unavailable.',details:String(error.message||error)});
    }
  }

  if (url.pathname === '/api/steam/details') {
    const id=(url.searchParams.get('id')||'').trim();
    if(!/^\d{1,12}$/.test(id)) return sendJson(res,400,{error:'Invalid Steam app ID.'});
    try {
      const [details,reviews]=await Promise.allSettled([
        fetchJson(`https://store.steampowered.com/api/appdetails?appids=${id}&l=english&cc=us`),
        fetchJson(`https://api.steampowered.com/IUserReviewsService/GetAppReviews/v1/?input_json=${encodeURIComponent(JSON.stringify({appid:Number(id),filter:0,languages:['all'],review_type:0,purchase_type:1,num_per_page:1}))}`)
      ]);
      const entry=details.status==='fulfilled'?details.value[id]:null;
      if(!entry?.success) return sendJson(res,404,{error:'No public Steam store details for this app.'});
      return sendJson(res,200,{info:entry.data,reviews:reviews.status==='fulfilled'?(reviews.value.response?.query_summary||null):null,source:'Steam Store'});
    } catch(error) { return sendJson(res,502,{error:'Could not fetch Steam details.',details:String(error.message||error)}); }
  }

  if (url.pathname === '/api/igdb/time') {
    const q=(url.searchParams.get('q')||'').trim();
    if(q.length<2) return sendJson(res,400,{error:'Enter a game title.'});
    const key=`igdb:${q.toLowerCase()}`;
    if(cache.has(key) && Date.now()-cache.get(key).at<24*60*60*1000) return sendJson(res,200,cache.get(key).data);
    try {
      const escaped=q.replace(/\\/g,'\\\\').replace(/"/g,'\\"');
      const matches=await igdbPost('games',`search "${escaped}"; fields id,name; limit 8;`);
      if(!Array.isArray(matches)||!matches.length) return sendJson(res,404,{error:'No IGDB match found.'});
      const normal=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
      const exact=matches.find(g=>normal(g.name)===normal(q)) || matches[0];
      const times=await igdbPost('game_time_to_beats',`fields hastily,normally,completely,count; where game_id = ${Number(exact.id)}; limit 1;`);
      const t=times?.[0];
      const data={game:exact.name,source:'IGDB',sampleCount:Number(t?.count)||0,hastilyHours:t?.hastily?Number((t.hastily/3600).toFixed(1)):null,normallyHours:t?.normally?Number((t.normally/3600).toFixed(1)):null,completelyHours:t?.completely?Number((t.completely/3600).toFixed(1)):null};
      cache.set(key,{at:Date.now(),data});
      return sendJson(res,200,data);
    } catch(error) {
      const message=String(error.message||error);
      return sendJson(res,message.includes('not configured')?503:502,{error:message});
    }
  }

  return sendJson(res,404,{error:'API route not found.'});
}

function serveStatic(req,res,url) {
  let pathname;
  try { pathname=decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
  if(pathname==='/') pathname='/index.html';
  const target=path.resolve(ROOT,`.${pathname}`);
  if(target!==ROOT && !target.startsWith(ROOT+path.sep)){res.writeHead(403);return res.end('Forbidden');}
  fs.stat(target,(err,stat)=>{
    if(err||!stat.isFile()){res.writeHead(404);return res.end('Not found');}
    const type=mimeTypes[path.extname(target).toLowerCase()]||'application/octet-stream';
    res.writeHead(200,{'Content-Type':type,'Cache-Control':path.extname(target)==='.html'?'no-cache':'public, max-age=3600','X-Content-Type-Options':'nosniff'});
    if(req.method==='HEAD')return res.end();
    fs.createReadStream(target).pipe(res);
  });
}

const server=http.createServer((req,res)=>{
  let url;
  try{url=new URL(req.url,`http://${req.headers.host||'localhost'}`);}catch{res.writeHead(400);return res.end('Bad request');}
  if(url.pathname.startsWith('/api/'))return handleSharedApi(req,res,url.pathname,url.searchParams);
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});return res.end('Method not allowed');}
  return serveStatic(req,res,url);
});
server.listen(PORT,'127.0.0.1',()=>console.log(`PLAYSTATE is running at http://localhost:${PORT}`));
