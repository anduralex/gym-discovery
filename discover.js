// S9 Discover: cele mai importante 5 stiri de fitness/sanatate ale zilei -> discover.json.
// Ruleaza zilnic in repo-ul PUBLIC anduralex/gym-discovery (GitHub Actions); jobul face commit cu discover.json,
// iar aplicatia il citeste de la raw.githubusercontent.com cand are internet. Fara conturi, fara date personale.
//  1. ia titlurile din ultimele 72 de ore din fluxurile RSS ale unor surse de incredere (FEEDS)
//  2. Gemini (gratuit, fara cautare) alege cele mai importante 5 si le rezuma in RO/EN/FR
//  3. linkul si sursa vin din RSS, nu de la AI -> mereu articole reale
//  4. fara repetari: history.json tine stirile din ultimele 14 zile; nu mai apar nici ele, nici aceeasi stire de la alta sursa
// Secret GitHub (in gym-discovery): GEMINI_API_KEY (exact acest nume). Sursa de adevar: acest fisier (copiat in gym-discovery).
// Local: GEMINI_API_KEY=... node discover.js   (scrie discover.json in folderul curent)
'use strict';
const fs = require('fs'), https = require('https');
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const HOURS = 72;
const PER_SRC = 2;   // maxim 2 stiri de la aceeasi sursa (diversitate)
const HIST_DAYS = 14; // o stire publicata nu mai apare 14 zile
const RETRY = [15, 30, 60, 120]; // secunde intre incercari, daca AI-ul e ocupat
const FEEDS = [
  ['ScienceDaily', 'https://www.sciencedaily.com/rss/health_medicine/fitness.xml'],
  ['ScienceDaily', 'https://www.sciencedaily.com/rss/health_medicine/nutrition.xml'],
  ['ScienceDaily', 'https://www.sciencedaily.com/rss/mind_brain/sleep_disorders.xml'],
  ['BBC Health', 'https://feeds.bbci.co.uk/news/health/rss.xml'],
  ['NYT Well', 'https://rss.nytimes.com/services/xml/rss/nyt/Well.xml'],
  ['Medical Xpress', 'https://medicalxpress.com/rss-feed/sports-medicine-news/'],
  ['Nature', 'https://www.nature.com/subjects/nutrition.rss'],
  ['OMS', 'https://www.who.int/rss-feeds/news-english.xml'],
  ['NPR Health', 'https://feeds.npr.org/1128/rss.xml'],
  ['Science News', 'https://www.sciencenews.org/feed'],
  ['Runner\'s World', 'https://www.runnersworld.com/rss/all.xml/']
];

function req(url, opt, body, hops) {
  return new Promise((res, rej) => {
    const r = https.request(url, Object.assign({ timeout: 60000, maxHeaderSize: 131072, headers: { 'user-agent': 'Mozilla/5.0 (sala-discover)' } }, opt || {}), x => {
      if (x.statusCode >= 300 && x.statusCode < 400 && x.headers.location && (hops || 0) < 3) { x.resume(); return res(req(new URL(x.headers.location, url).href, opt, body, (hops || 0) + 1)); }
      let d = ''; x.setEncoding('utf8'); x.on('data', c => d += c); x.on('end', () => res({ status: x.statusCode, text: d }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', rej); if (body) r.write(body); r.end();
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const ent = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] || m;
  const hex = e[1] === 'x' || e[1] === 'X', n = parseInt(e.slice(hex ? 2 : 1), hex ? 16 : 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
});
const clean = s => ent(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (x, t) => { const m = x.match(new RegExp('<' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + t + '>', 'i')); return m ? m[1] : ''; };

// RSS -> [{src,title,desc,url,t}] din ultimele HOURS ore
function parseRss(xml, src, now) {
  return (xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || []).map(it => {
    const t = Date.parse(clean(tag(it, 'pubDate') || tag(it, 'dc:date')));
    return { src, title: clean(tag(it, 'title')), desc: clean(tag(it, 'description')).slice(0, 700), url: clean(tag(it, 'link')), t };
  }).filter(x => x.title && /^https?:\/\//.test(x.url) && x.t && now - x.t < HOURS * 3600e3 && x.t - now < 3600e3);
}

// ---- fara repetari (25.12): aceeasi stire = acelasi link sau titlu cu aceleasi cuvinte-cheie ----
const STOP = new Set(('the and for with from that this your you are was were has have had its into over under after before about than then they them their what when which while will would could should can may might must not but more less most very just also only even study studies research researchers new news health healthy people says said finds found shows show suggest suggests linked link risk risks help helps could make makes made how why who does doing done year years day days week weeks time times good best better worse ways way reduce reduces lower lowers cut cuts boost boosts increase increases raise raises improve improves').split(' '));
function words(t) {
  return new Set(noDia(String(t || '')).toLowerCase().replace(/[’']s\b/g, '').split(/[^a-z0-9]+/)
    .filter(w => w.length >= 4 && !STOP.has(w)).map(w => w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}
function similar(a, b) {
  const A = words(a), B = words(b); if (A.size < 2 || B.size < 2) return false;
  let n = 0; A.forEach(w => { if (B.has(w)) n++; });
  return n / Math.min(A.size, B.size) >= 0.6;
}
const histTitles = h => h.reduce((a, x) => a.concat([x.t, x.en].filter(Boolean)), []);
// istoricul din ultimele HIST_DAYS zile; la prima rulare porneste din discover.json-ul de ieri
function loadHist(histJson, prevJson, now) {
  let h = []; try { h = JSON.parse(histJson || '[]'); } catch (e) { h = []; }
  if (!Array.isArray(h)) h = [];
  try { const p = JSON.parse(prevJson || 'null'); if (p && Array.isArray(p.items)) p.items.forEach(x => { if (x && x.url && !h.some(y => y.url === x.url)) h.push({ d: p.date || '', url: x.url, en: (x.b || {}).en || '' }); }); } catch (e) { /* fara fisier vechi */ }
  const lim = roDate(new Date(now - HIST_DAYS * 864e5));
  return h.filter(x => x && x.url && (!x.d || x.d >= lim));
}
// scoate din lista RSS articolele deja aratate si pe cele despre aceeasi stire
function fresh(list, hist) {
  const urls = new Set(hist.map(x => x.url)), T = histTitles(hist);
  return list.filter(x => !urls.has(x.url) && !T.some(t => similar(x.title, t)));
}
function addHist(hist, out, list) {
  const add = out.items.map(x => ({ d: out.date, url: x.url, t: (list.find(y => y.url === x.url) || {}).title || '', en: x.b.en }));
  return hist.filter(x => !add.some(y => y.url === x.url)).concat(add);
}

const L3 = { type: 'OBJECT', properties: { ro: { type: 'STRING' }, en: { type: 'STRING' }, fr: { type: 'STRING' } }, required: ['ro', 'en', 'fr'] };
const SCHEMA = { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, b: L3, p: L3 }, required: ['i', 'b', 'p'] } } }, required: ['items'] };

function prompt(list, hist) {
  const H = (hist || []).map(x => x.en || x.t).filter(Boolean);
  return `Esti editorul unei aplicatii de sala. Mai jos sunt titlurile din ultimele zile din surse de incredere.
Alege cele mai importante 8 (ordonate) pentru cineva care merge la sala si vrea sa traiasca sanatos (antrenament, fitness, nutritie,
somn, recuperare, sanatate generala cu impact practic). Evita politica sanitara, cazuri individuale, boli rare si dubluri.
Ordoneaza-le de la cea mai importanta. Prefera surse diferite (sursa e intre paranteze drepte). Pentru fiecare: i = numarul stirii din lista, b = fraza principala (titlu clar, scurt),
p = rezumatul stirii in 2-3 fraze (35-50 de cuvinte), din care cititorul intelege complet ideea fara sa deschida
articolul: ce s-a descoperit sau ce s-a spus, la cine / pe ce studiu, cifrele importante si ce inseamna practic. Scrie b si p in romana corecta, CU diacritice (ă, â, î, ș, ț), in engleza si in franceza.
Nu inventa nimic in afara de ce reiese din titlu si descriere. Scrie corect gramatical, fara greseli de tipar. Adreseaza-te cititorului cu "tu" (nu cu "dumneavoastra").
Nu alege nicio stire care e despre acelasi subiect / acelasi studiu ca una deja aratata in ultimele 14 zile (lista de mai jos), nici daca vine de la alta publicatie, si nu alege doua stiri despre acelasi lucru.
${H.length ? 'Deja aratate (NU le repeta):\n' + H.map(t => '- ' + t).join('\n') + '\n' : ''}Raspunde DOAR cu JSON: {"items":[{"i":0,"b":{"ro":"","en":"","fr":""},"p":{"ro":"","en":"","fr":""}}]}

` + list.map((x, i) => i + '. [' + x.src + '] ' + x.title + (x.desc ? ' — ' + x.desc : '')).join('\n');
}

// romana in aplicatie e fara diacritice: AI-ul scrie corect cu diacritice, le scoatem aici
const noDia = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ziua curenta dupa ora Romaniei (YYYY-MM-DD)
function roDate(now) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = t => (p.find(x => x.type === t) || {}).value;
  return g('year') + '-' + g('month') + '-' + g('day');
}

// raspunsul Gemini + lista RSS -> {v,date,at,items:[{b,p,src,url}]}; minim 3 stiri valide
function build(resp, list, now, hist) {
  now = now || new Date();
  const cand = (resp.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).map(p => p.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('raspuns fara JSON');
  let j; try { j = JSON.parse(m[0]); } catch (e) { throw new Error('JSON invalid: ' + e.message + ' · ' + m[0].slice(0, 160).replace(/\s+/g, ' ')); }
  const seen = {}, per = {}, T = histTitles(hist || []), kept = [];
  const L = o => { o = o || {}; const ro = noDia(String(o.ro || '').trim()); return { ro, en: String(o.en || ro).trim(), fr: String(o.fr || ro).trim() }; };
  const out = (j.items || []).filter(x => x && list[x.i] && !seen[x.i] && (seen[x.i] = 1))
    .map(x => ({ b: L(x.b), p: L(x.p), src: list[x.i].src, url: list[x.i].url }))
    .filter(x => x.b.ro && !T.some(t => similar(x.b.en, t) || similar(list.find(y => y.url === x.url).title, t)))
    .filter(x => { const t = list.find(y => y.url === x.url).title; if (kept.some(k => similar(k.b.en, x.b.en) || similar(k.t, t))) return false; kept.push({ b: x.b, t }); return true; })
    .filter(x => (per[x.src] = (per[x.src] || 0) + 1) <= PER_SRC).slice(0, 5);
  if (out.length < 3) throw new Error('prea putine stiri valide: ' + out.length);
  return { v: 1, date: roDate(now), at: now.toISOString(), items: out };
}

async function main() {
  const key = process.env.GEMINI_API_KEY; if (!key) throw new Error('lipseste GEMINI_API_KEY');
  const now = Date.now(); let list = [];
  for (const [src, url] of FEEDS) {
    try { const r = await req(url); if (r.status !== 200) throw new Error('HTTP ' + r.status); const a = parseRss(r.text, src, now); list = list.concat(a); console.log(src, a.length); }
    catch (e) { console.log('flux esuat:', src, e.message); }
  }
  const rd = f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };
  const hist = loadHist(rd('history.json'), rd('discover.json'), now);
  const u = {}; list = list.filter(x => !u[x.url] && (u[x.url] = 1)).sort((a, b) => b.t - a.t);
  const n0 = list.length; list = fresh(list, hist).slice(0, 120);
  console.log('istoric:', hist.length, 'stiri; titluri noi:', list.length, 'din', n0);
  if (list.length < 5) throw new Error('prea putine titluri: ' + list.length);
  let out, err;
  // Gemini gratuit raspunde uneori 503 (prea aglomerat): reincercam cu pauze tot mai lungi (in total ~4 min)
  for (let t = 0; t < RETRY.length + 1 && !out; t++) {
    if (t) { console.log('astept', RETRY[t - 1], 's'); await new Promise(r => setTimeout(r, RETRY[t - 1] * 1000)); }
    try {
      const r = await req(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key } },
        JSON.stringify({ contents: [{ parts: [{ text: prompt(list, hist) }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.3 } }));
      if (r.status !== 200) throw new Error('Gemini ' + r.status + ' ' + r.text.slice(0, 200));
      out = build(JSON.parse(r.text), list, new Date(), hist);
    } catch (e) { err = e; console.log('incercarea', t + 1, 'a esuat:', e.message); }
  }
  if (!out) throw err;
  fs.writeFileSync('discover.json', JSON.stringify(out, null, 1));
  fs.writeFileSync('history.json', JSON.stringify(addHist(hist, out, list), null, 1));
  out.items.forEach((x, i) => console.log(i + 1, x.b.ro, '|', x.src));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { RETRY, build, parseRss, prompt, clean, roDate, noDia, FEEDS, similar, fresh, loadHist, addHist, HIST_DAYS };
