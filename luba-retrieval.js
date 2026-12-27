"use strict";
/**
 * Moteur de récupération d'Exaucé — algorithme « anytime » borné par un budget de temps.
 *
 * 1. ROUTAGE BAYÉSIEN  : P(type | requête) = softmax(ln prior + λ·indices). Chaque source a une pertinence rel[source][type].
 *                        Utilité U_i = Σ_k P(k)·rel_ik × fiabilité_i. On interroge toutes les sources dont U_i ≥ seuil.
 * 2. APPRENTISSAGE     : bandit UCB1. Fiabilité_i = (succès+1)/(essais+2) (moyenne Beta(1,1)) + bonus d'exploration c·√(ln N/n_i).
 *                        Les latences suivent Welford (moyenne, variance) → délai_i = clamp(μ + 2σ). Tout est persisté.
 * 3. EXÉCUTION         : toutes les sources partent en parallèle, chacune avec son délai ; arrêt anticipé dès qu'il y a
 *                        assez de sources INDÉPENDANTES (+ courte grâce), sinon à l'échéance globale. On rend ce qu'on a.
 * 4. FUSION            : Reciprocal Rank Fusion  RRF(d) = Σ_i w_i /(k + rang_i(d))   (k petit : listes courtes)
 *                        + BM25 sur titres/extraits (IDF estimé sur le lot) + autorité du domaine.
 *                        S(d) = 0,5·RRF_norm + 0,35·BM25_norm + 0,15·autorité.
 * 5. CONFIANCE         : P(vrai) = 1 − Π_o (1 − p_o), p_o = min(0,95, S_o)·fiabilité, un seul document par source indépendante o.
 */
const fs = require("fs");
const path = require("path");
const S = require("./luba-sources");

const UA = "Mozilla/5.0 (compatible; ExauceBot/1.0)";
const enc = encodeURIComponent;
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const strip = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const cut = (s, n) => strip(s).slice(0, n);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const orgOf = (u) => host(u).split(".").slice(-2).join(".");
const year = (d) => String(d || "").slice(0, 4);

const soft = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => { const t = setTimeout(() => r(null), ms); t.unref?.(); })]);   // enrichissement facultatif : ne retarde jamais la source

// ——— Sources (API publiques sans clé) ———
const ADAPTERS = [
  { id: "wikipedia", org: "wikipedia.org", prior: 1, rel: { general: .9, person: .95, music: .6, tech: .5, news: .3, place: .8, book: .6, screen: .7, science: .7 },
    async run(q, { J }) {
      const one = async (lang) => ((await J(`https://${lang}.wikipedia.org/w/rest.php/v1/search/page?q=${enc(q)}&limit=3`).catch(() => null))?.pages || []).map((p) => ({ title: lang === "en" ? `${p.title} (Wikipedia EN)` : p.title, url: `https://${lang}.wikipedia.org/wiki/${enc(p.key)}`, snippet: cut(p.excerpt || p.description, 300), key: p.key, lang }));
      const [fr, en] = await Promise.all([one("fr"), one("en")]);
      const docs = [...fr, ...en];
      if (fr[0]) { const sum = await soft(J(`https://fr.wikipedia.org/api/rest_v1/page/summary/${enc(fr[0].key)}`), 900); if (sum?.extract && sum.type !== "disambiguation") docs[0].snippet = cut(sum.extract, 800); }
      return docs;
    } },
  { id: "wikidata", org: "wikidata.org", prior: .9, rel: { general: .5, person: .7, place: .6, book: .5, screen: .5, music: .5 },
    async run(q, { J }) { return ((await J(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${enc(q)}&language=fr&uselang=fr&format=json&limit=3&origin=*`)).search || []).map((e) => ({ title: e.label || e.id, url: `https://www.wikidata.org/wiki/${e.id}`, snippet: cut(e.description || "", 200) })); } },
  { id: "ddg", org: "duckduckgo.com", prior: .8, rel: { general: .7, person: .6, music: .5, tech: .5, news: .3, place: .5, book: .5, screen: .5, science: .5 },
    async run(q, { J }) {
      const d = await J(`https://api.duckduckgo.com/?q=${enc(q)}&format=json&no_html=1&skip_disambig=1&t=exauce`);
      const out = [];
      if (d.AbstractText && d.AbstractURL) out.push({ title: d.Heading || q, url: d.AbstractURL, snippet: cut(d.AbstractText, 700), org: orgOf(d.AbstractURL) });
      for (const t of (d.RelatedTopics || []).filter((x) => x.FirstURL).slice(0, 3)) out.push({ title: cut(t.Text, 90), url: t.FirstURL, snippet: cut(t.Text, 300) });
      return out;
    } },
  { id: "news", org: "news.google.com", prior: .75, rel: { news: .95, person: .6, general: .45, screen: .4, music: .4, tech: .4, place: .3 },
    async run(q, { T }) {
      const xml = await T(`https://news.google.com/rss/search?q=${enc(q)}&hl=fr&gl=FR&ceid=FR:fr`);
      const seen = new Set(), out = [];
      for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const it = m[1], title = strip((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1]), link = strip((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
        const src = it.match(/<source url="([^"]+)">([\s\S]*?)<\/source>/), pub = src ? orgOf(src[1]) : "news.google.com";
        if (!title || !link || seen.has(pub)) continue; seen.add(pub);
        out.push({ title: title.replace(/\s+-\s+[^-]+$/, ""), url: link, snippet: `${strip(src?.[2] || "Presse")} · ${strip((it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]).slice(0, 16)}`, org: pub, siteUrl: src?.[1] });
        if (out.length >= 6) break;
      }
      return out;
    } },
  { id: "deezer", org: "deezer.com", prior: .8, rel: { music: .95, person: .45 },
    async run(q, { J }) {
      const a = (await J(`https://api.deezer.com/search/artist?q=${enc(q)}&limit=3`)).data || [];
      const out = a.map((x) => ({ title: x.name, url: x.link, snippet: `Artiste Deezer · ${Number(x.nb_fan || 0).toLocaleString("fr-FR")} fans` }));
      if (a[0]) for (const t of ((await soft(J(`https://api.deezer.com/artist/${a[0].id}/top?limit=3`), 700))?.data || [])) out.push({ title: `${t.title} — ${a[0].name}`, url: t.link, snippet: `Titre populaire · album « ${t.album?.title || "?"} »` });
      return out;
    } },
  { id: "itunes", org: "apple.com", prior: .8, rel: { music: .85, tech: .5, screen: .5, person: .3, book: .3 },
    async run(q, { J }) { return ((await J(`https://itunes.apple.com/search?term=${enc(q)}&limit=6&country=fr`)).results || []).map((r) => ({ title: r.trackName || r.collectionName || r.artistName, url: r.trackViewUrl || r.collectionViewUrl || r.artistLinkUrl || r.artistViewUrl, snippet: cut(`${r.kind || r.wrapperType} · ${r.artistName || ""} · ${r.primaryGenreName || ""} · ${year(r.releaseDate)} ${r.description ? `· ${r.description}` : ""}`, 300) })).filter((d) => d.url); } },
  { id: "musicbrainz", org: "musicbrainz.org", prior: .75, rel: { music: .8, person: .35 },
    async run(q, { J }) { return ((await J(`https://musicbrainz.org/ws/2/artist/?query=${enc(q)}&fmt=json&limit=3`)).artists || []).map((a) => ({ title: a.name, url: `https://musicbrainz.org/artist/${a.id}`, snippet: cut(`${a.type || "Artiste"} · ${a.country || ""} · ${a.disambiguation || ""} · depuis ${a["life-span"]?.begin || "?"} · ${(a.tags || []).slice(0, 4).map((t) => t.name).join(", ")}`, 250) })); } },
  { id: "stackoverflow", org: "stackoverflow.com", prior: .85, rel: { tech: .95 },
    async run(q, { J }) { return ((await J(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${enc(q)}&site=stackoverflow&pagesize=4`)).items || []).map((i) => ({ title: strip(i.title), url: i.link, snippet: `${i.score} votes · ${i.answer_count} réponse(s)${i.is_answered ? " · résolu" : ""} · ${(i.tags || []).join(", ")}` })); } },
  { id: "hackernews", org: "ycombinator.com", prior: .6, rel: { tech: .6, news: .4, general: .2 },
    async run(q, { J }) { return ((await J(`https://hn.algolia.com/api/v1/search?query=${enc(q)}&hitsPerPage=4&tags=story`)).hits || []).map((h) => ({ title: h.title || h.story_title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, snippet: `${h.points || 0} points · ${h.num_comments || 0} commentaires` })).filter((d) => d.title); } },
  { id: "github", org: "github.com", prior: .8, rel: { tech: .8, general: .15, person: .15 },
    async run(q, { J }) { return ((await J(`https://api.github.com/search/repositories?q=${enc(q)}&per_page=3`, { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) })).items || []).map((r) => ({ title: r.full_name, url: r.html_url, snippet: cut(`${r.description || "sans description"} ★${r.stargazers_count} ${r.language || ""}`, 250) })); } },
  { id: "openlibrary", org: "openlibrary.org", prior: .8, rel: { book: .95, person: .2 },
    async run(q, { J }) { return ((await J(`https://openlibrary.org/search.json?q=${enc(q)}&limit=4`)).docs || []).map((b) => ({ title: b.title, url: `https://openlibrary.org${b.key}`, snippet: cut(`${(b.author_name || []).join(", ")} · ${b.first_publish_year || "?"} · ${b.subject?.slice(0, 4).join(", ") || ""}`, 250) })); } },
  { id: "osm", org: "openstreetmap.org", prior: .8, rel: { place: .95 },
    async run(q, { J }) { return ((await J(`https://nominatim.openstreetmap.org/search?q=${enc(q)}&format=json&limit=3&accept-language=fr`)) || []).map((p) => ({ title: p.display_name.split(",")[0], url: `https://www.openstreetmap.org/${p.osm_type}/${p.osm_id}`, snippet: cut(p.display_name, 250) })); } },
  { id: "crossref", org: "crossref.org", prior: .8, rel: { science: .9 },
    async run(q, { J }) { return (((await J(`https://api.crossref.org/works?query=${enc(q)}&rows=3`)).message || {}).items || []).map((w) => ({ title: (w.title || [])[0], url: `https://doi.org/${w.DOI}`, snippet: cut(`${(w.author || []).slice(0, 3).map((a) => `${a.given || ""} ${a.family || ""}`).join(", ")} · ${(w["container-title"] || [])[0] || ""} · ${year(w.issued?.["date-parts"]?.[0]?.[0])}`, 250) })).filter((d) => d.title); } },
  { id: "tvmaze", org: "tvmaze.com", prior: .7, rel: { screen: .85 },
    async run(q, { J }) { return ((await J(`https://api.tvmaze.com/search/shows?q=${enc(q)}`)) || []).slice(0, 3).map((r) => ({ title: r.show.name, url: r.show.url, snippet: cut(`${r.show.genres?.join(", ") || ""} · depuis ${year(r.show.premiered)} · ${r.show.summary || ""}`, 350) })); } }
];

// ——— Routage bayésien ———
const KINDS = ["general", "person", "music", "tech", "news", "place", "book", "screen", "science"];
const PRIOR = { general: .3, person: .2, music: .08, tech: .12, news: .12, place: .06, book: .04, screen: .05, science: .03 };
const CUES = {
  person: /qui est|tu connais|connais-tu|c'est qui|biograph|ne le|age de/, music: /chanson|album|clip|artiste|chanteu|rappeu|musique|titre|single|concert|groupe|spotify|deezer/,
  tech: /github|\bcode\b|\bapi\b|bug|erreur|npm|python|javascript|firebase|azure|package|framework|application|store|developp|logiciel|serveur|docker|sdk|publier/, news: /actualit|\bnews\b|aujourd|dernier|hier|202\d|resultat|score|annonce|sortie|election/,
  place: /\bou se\b|adresse|ville|pays|carte|hotel|restaurant|route|quartier|capitale/, book: /livre|roman|auteur|isbn|ecrivain/, screen: /\bfilm|serie|acteur|actrice|bande-annonce|netflix|saison|episode|realisateur/, science: /etude|scientifi|paper|theoreme|medical|maladie|molecule/
};
function kindProbs(query, message, isEntity) {
  const t = norm(`${message} ${query}`), logit = {};
  for (const k of KINDS) logit[k] = Math.log(PRIOR[k]) + 1.6 * (CUES[k]?.test(t) ? 1 : 0);
  if (isEntity) logit.person += 1.2;
  if (/[-_.\d]/.test(query) && !/\s/.test(query)) logit.tech += 1.4;          // identifiant technique (xau-cd, v2.3…)
  const m = Math.max(...Object.values(logit)), e = Object.fromEntries(KINDS.map((k) => [k, Math.exp(logit[k] - m)])), z = Object.values(e).reduce((a, b) => a + b, 0);
  return Object.fromEntries(KINDS.map((k) => [k, e[k] / z]));
}

// ——— Apprentissage (bandit UCB1 + latences de Welford), persistant ———
let statFile = null, stats = {}, dirty = null;
const st = (id) => (stats[id] ||= { n: 0, hits: 0, lat: 0, m2: 0 });
function init({ dir } = {}) {
  if (!dir) return; try { fs.mkdirSync(dir, { recursive: true }); statFile = path.join(dir, "retrieval-stats.json"); if (fs.existsSync(statFile)) stats = JSON.parse(fs.readFileSync(statFile, "utf8")); } catch { stats = {}; }
}
const save = () => { if (!statFile || dirty) return; dirty = setTimeout(() => { dirty = null; try { fs.writeFileSync(statFile, JSON.stringify(stats)); } catch { /* facultatif */ } }, 2000); dirty.unref?.(); };
const reliability = (id) => { const s = st(id); return (s.hits + 3) / (s.n + 4); };                                  // moyenne de Beta(3,1) : prior optimiste, corrigé par l'expérience
const ucb = (id, N) => { const s = st(id); return Math.min(1, reliability(id) + 0.15 * Math.sqrt(Math.log(N + 1) / (s.n + 1))); };
const timeoutOf = (id, cap) => { const s = st(id); if (s.n < 5) return Math.min(cap, 2400); const sd = Math.sqrt(s.m2 / Math.max(1, s.n - 1)); return Math.max(900, Math.min(cap, s.lat + 2 * sd + 200)); };
function record(id, ms, hit) { const s = st(id); s.n++; if (hit) s.hits++; const d = ms - s.lat; s.lat += d / s.n; s.m2 += d * (ms - s.lat); save(); }

// ——— Fusion : RRF + BM25 + autorité ———
const STOPW = new Set("le la les un une des du de et ou en au aux ce ces est sont que qui quoi pour par sur dans avec the and for what who how tu connais".split(" "));
const toks = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOPW.has(w));
const urlKey = (u) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, "")}${x.pathname.replace(/\/$/, "")}`.toLowerCase(); } catch { return String(u); } };

function bm25(docs, query) {
  const q = [...new Set(toks(query))], N = docs.length || 1;
  const bag = docs.map((d) => toks(`${d.title} ${d.title} ${d.snippet}`)), avg = bag.reduce((a, b) => a + b.length, 0) / N || 1;
  const df = Object.fromEntries(q.map((w) => [w, bag.filter((b) => b.includes(w)).length]));
  return bag.map((b) => q.reduce((s, w) => { const tf = b.filter((x) => x === w).length; if (!tf) return s; const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5)); return s + idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * b.length / avg)); }, 0));
}
/** lists : [{ id, docs:[…] }] → documents dédupliqués avec score RRF cumulé. */
function rrf(lists, k = 10) {
  const m = new Map();
  for (const { id, docs } of lists) docs.forEach((d, i) => {
    const key = urlKey(d.url) || norm(d.title), w = 0.5 + reliability(id);
    const e = m.get(key) || { ...d, adapters: new Set(), rrf: 0 };
    e.rrf += w / (k + i + 1); e.adapters.add(id); if ((d.snippet || "").length > (e.snippet || "").length) e.snippet = d.snippet; m.set(key, e);
  });
  return [...m.values()];
}
function fuse(lists, query) {
  const docs = rrf(lists), b = bm25(docs, query), maxR = Math.max(...docs.map((d) => d.rrf), 1e-9), maxB = Math.max(...b, 1e-9);
  return docs.map((d, i) => ({ ...d, bm25: b[i], score: 0.5 * (d.rrf / maxR) + 0.35 * (b[i] / maxB) + 0.15 * (S.isPriority(d.url) || /wikipedia|wikidata|gouv|\.gov/.test(host(d.url)) ? 1 : 0.5) }))
    .filter((d) => d.bm25 > 0).sort((a, b2) => b2.score - a.score);
}
/** P(vrai) = 1 − Π(1 − p_o), un seul document par source indépendante. */
function confidence(docs) {
  const best = new Map();
  for (const d of docs) { const o = d.org || orgOf(d.url), p = Math.min(0.95, d.score) * Math.max(...[...d.adapters].map(reliability)); if (!best.has(o) || best.get(o) < p) best.set(o, p); }
  return { value: 1 - [...best.values()].reduce((a, p) => a * (1 - p), 1), orgs: best.size };
}

// ——— Orchestrateur « anytime » ———
async function retrieve(query, message, { isEntity = true, budgetMs = 5200, minOrgs = 5, threshold = 0.15, http = null } = {}) {
  const t0 = Date.now(), P = kindProbs(query, message, isEntity), N = Object.values(stats).reduce((a, s) => a + s.n, 0);
  const chosen = ADAPTERS.map((a) => ({ a, u: KINDS.reduce((s, k) => s + P[k] * (a.rel[k] || 0), 0) * a.prior * ucb(a.id, N) })).filter((x) => x.u >= threshold || x.a.id === "wikipedia").sort((x, y) => y.u - x.u).slice(0, 10);
  const getJ = http?.json || (async (url, headers = {}, signal) => { const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
  const getT = http?.text || (async (url, headers = {}, signal) => { const r = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
  return new Promise((resolve) => {
    const lists = [], timing = {}, ctrls = [];
    let pending = chosen.length, done = false;
    const orgCount = () => new Set(lists.flatMap((l) => l.docs.map((d) => d.org || orgOf(d.url)))).size;
    const finish = () => {
      if (done) return; done = true; clearTimeout(hard); ctrls.forEach((c) => c.abort());
      const docs = fuse(lists, query), used = new Set(docs.flatMap((d) => [...d.adapters]));
      for (const { a } of chosen) record(a.id, timing[a.id] ?? Date.now() - t0, used.has(a.id));       // apprentissage : un « succès » = au moins un document pertinent retenu
      resolve({ docs, confidence: confidence(docs), kinds: P, attempted: chosen.map((x) => x.a.id), answered: [...used], elapsedMs: Date.now() - t0 });
    };
    const hard = setTimeout(finish, budgetMs);
    const check = () => { const el = Date.now() - t0; if (pending === 0) return finish(); if (el >= 1000 && orgCount() >= minOrgs) setTimeout(finish, Math.min(350, Math.max(0, budgetMs - el))); };   // assez de sources indépendantes : courte grâce puis arrêt
    for (const { a } of chosen) {
      const c = new AbortController(); ctrls.push(c);
      const timer = setTimeout(() => c.abort(), timeoutOf(a.id, budgetMs)), s0 = Date.now();
      const ctx = { J: (url, h) => getJ(url, h, c.signal), T: (url, h) => getT(url, h, c.signal) };
      Promise.resolve().then(() => a.run(query, ctx)).then((docs) => {
        timing[a.id] = Date.now() - s0;
        const ok = (docs || []).filter((d) => d?.title && d.url).map((d, i) => ({ ...d, org: d.org || a.org, adapter: a.id, rank: i + 1 }));
        if (!done && ok.length) lists.push({ id: a.id, docs: ok });
      }).catch(() => { timing[a.id] = Date.now() - s0; }).finally(() => { clearTimeout(timer); pending--; check(); });
    }
  });
}

module.exports = { retrieve, init, kindProbs, fuse, rrf, bm25, confidence, reliability, ADAPTERS, stats: () => stats, _reset: () => { stats = {}; } };
