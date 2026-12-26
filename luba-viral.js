"use strict";
// Sélection de vidéos « virales » : vues (échelle logarithmique) + fraîcheur + pertinence + chaîne officielle.
const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** « 1,2 M de vues », « 345 k views », « 12 345 678 vues », « 2.4B » → nombre (0 si inconnu). */
function parseViews(text) {
  const t = norm(text).replace(/\u202f|\u00a0/g, " ");
  const m = t.match(/(\d[\d\s.,]*)\s*(milliards?|md|b|millions?|m|mille|k)?\b/);
  if (!m) return 0;
  let raw = m[1].trim(), unit = m[2] || "";
  let n;
  if (unit) n = parseFloat(raw.replace(/\s/g, "").replace(",", "."));
  else n = parseFloat(raw.replace(/[\s.,](?=\d{3}\b)/g, "").replace(",", "."));
  if (!Number.isFinite(n)) return 0;
  const mult = /^(milliard|md$|b$)/.test(unit) ? 1e9 : /^(million|m$)/.test(unit) ? 1e6 : /^(mille|k$)/.test(unit) ? 1e3 : 1;
  return Math.round(n * mult);
}
/** « il y a 3 ans », « 2 years ago », « 5 mois » → âge en années. */
function ageYears(text) {
  const t = norm(text), m = t.match(/(\d+)\s*(an|ans|year|years|mois|month|months|semaine|semaines|week|weeks|jour|jours|day|days|heure|heures|hour|hours)/);
  if (!m) return null;
  const n = +m[1], u = m[2];
  return /^(an|year)/.test(u) ? n : /^(mois|month)/.test(u) ? n / 12 : /^(semaine|week)/.test(u) ? n / 52 : /^(jour|day)/.test(u) ? n / 365 : n / 8760;
}

/** Score viral : log10(vues) dominant, léger bonus récent, gros bonus chaîne officielle, forte pénalité hors-sujet. */
function viralScore(v, query, tokens, sameName) {
  const views = parseViews(v.views), age = ageYears(v.publishedAt);
  const text = new Set(tokens(`${v.title} ${v.channel || ""}`));
  const hit = tokens(query).filter((w) => text.has(w)).length;
  const need = Math.min(2, tokens(query).length);
  let s = Math.log10(views + 10) * 2;                       // 1 M vues ≈ 12 · 100 k ≈ 10 · 1 k ≈ 6
  if (age !== null) s += age <= 1 ? 1.5 : age <= 3 ? 0.8 : 0;
  if (sameName && sameName(v.channel, query)) s += 3;        // chaîne officielle
  if (hit < need) return -100;                               // pas le bon sujet : exclu
  const asked = norm(query);
  const meh = norm(v.title).match(/\b(reaction|react|cover|lyrics?|paroles|fan\s?made|tuto|parodie|slowed|reverb|nightcore|karaoke)\b/);
  if (meh && !asked.includes(meh[1])) s -= 2.5;                // reprises et réactions : seulement si demandées
  return s;
}

/** Fusionne les listes (pertinence + « les plus vues »), supprime les doublons, garde les n plus virales. */
function rankViral(lists, query, { tokens, sameName, n = 4 } = {}) {
  const seen = new Map();
  for (const l of lists) for (const v of l || []) if (v?.videoId && !seen.has(v.videoId)) seen.set(v.videoId, v);
  return [...seen.values()].map((v) => ({ v, s: viralScore(v, query, tokens, sameName) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.v);
}

module.exports = { parseViews, ageYears, viralScore, rankViral };
