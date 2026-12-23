// S9 Discover: cele mai importante 5 stiri de fitness/sanatate ale zilei -> discover.json.
// Ruleaza zilnic in repo-ul PUBLIC anduralex/gym-discovery (GitHub Actions); jobul face commit cu discover.json,
// iar aplicatia il citeste de la raw.githubusercontent.com cand are internet. Fara conturi, fara date personale.
//  1. ia titlurile din ultimele 72 de ore din fluxurile RSS ale unor surse de incredere (FEEDS)
//  2. Gemini (gratuit, fara cautare) alege cele mai importante 5 si le rezuma in RO/EN/FR
//  3. linkul si sursa vin din RSS, nu de la AI -> mereu articole reale
// Secret GitHub (in gym-discovery): GEMINI_API_KEY (exact acest nume). Sursa de adevar: acest fisier (copiat in gym-discovery).
// Local: GEMINI_API_KEY=... node discover.js   (scrie discover.json in folderul curent)
'use strict';
const fs = require('fs'), https = require('https');
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const HOURS = 72;
const PER_SRC = 2;   // maxim 2 stiri de la aceeasi sursa (diversitate)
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

const L3 = { type: 'OBJECT', properties: { ro: { type: 'STRING' }, en: { type: 'STRING' }, fr: { type: 'STRING' } }, required: ['ro', 'en', 'fr'] };
const SCHEMA = { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, b: L3, p: L3 }, required: ['i', 'b', 'p'] } } }, required: ['items'] };

function prompt(list) {
  return `Esti editorul unei aplicatii de sala. Mai jos sunt titlurile din ultimele zile din surse de incredere.
Alege cele mai importante 8 (ordonate) pentru cineva care merge la sala si vrea sa traiasca sanatos (antrenament, fitness, nutritie,
somn, recuperare, sanatate generala cu impact practic). Evita politica sanitara, cazuri individuale, boli rare si dubluri.
Ordoneaza-le de la cea mai importanta. Prefera surse diferite (sursa e intre paranteze drepte). Pentru fiecare: i = numarul stirii din lista, b = fraza principala (titlu clar, scurt),
p = rezumatul stirii in 2-3 fraze (35-50 de cuvinte), din care cititorul intelege complet ideea fara sa deschida
articolul: ce s-a descoperit sau ce s-a spus, la cine / pe ce studiu, cifrele importante si ce inseamna practic. Scrie b si p in romana corecta, CU diacritice (ă, â, î, ș, ț), in engleza si in franceza.
Nu inventa nimic in afara de ce reiese din titlu si descriere. Scrie corect gramatical, fara greseli de tipar. Adreseaza-te cititorului cu "tu" (nu cu "dumneavoastra").
Raspunde DOAR cu JSON: {"items":[{"i":0,"b":{"ro":"","en":"","fr":""},"p":{"ro":"","en":"","fr":""}}]}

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
function build(resp, list, now) {
  now = now || new Date();
  const cand = (resp.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).map(p => p.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('raspuns fara JSON');
  let j; try { j = JSON.parse(m[0]); } catch (e) { throw new Error('JSON invalid: ' + e.message + ' · ' + m[0].slice(0, 160).replace(/\s+/g, ' ')); }
  const seen = {}, per = {};
  const L = o => { o = o || {}; const ro = noDia(String(o.ro || '').trim()); return { ro, en: String(o.en || ro).trim(), fr: String(o.fr || ro).trim() }; };
  const out = (j.items || []).filter(x => x && list[x.i] && !seen[x.i] && (seen[x.i] = 1))
    .map(x => ({ b: L(x.b), p: L(x.p), src: list[x.i].src, url: list[x.i].url }))
    .filter(x => x.b.ro && (per[x.src] = (per[x.src] || 0) + 1) <= PER_SRC).slice(0, 5);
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
  const u = {}; list = list.filter(x => !u[x.url] && (u[x.url] = 1)).sort((a, b) => b.t - a.t).slice(0, 120);
  if (list.length < 5) throw new Error('prea putine titluri: ' + list.length);
  let out, err;
  for (let t = 0; t < 3 && !out; t++) {
    try {
      const r = await req(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key } },
        JSON.stringify({ contents: [{ parts: [{ text: prompt(list) }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.3 } }));
      if (r.status !== 200) throw new Error('Gemini ' + r.status + ' ' + r.text.slice(0, 200));
      out = build(JSON.parse(r.text), list);
    } catch (e) { err = e; console.log('incercarea', t + 1, 'a esuat:', e.message); }
  }
  if (!out) throw err;
  fs.writeFileSync('discover.json', JSON.stringify(out, null, 1));
  out.items.forEach((x, i) => console.log(i + 1, x.b.ro, '|', x.src));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { build, parseRss, prompt, clean, roDate, noDia, FEEDS };
