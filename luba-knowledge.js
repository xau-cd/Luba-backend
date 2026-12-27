"use strict";
// Mémoire de connaissances d'Exaucé : tout ce qu'il apprend lors de ses recherches (faits, sources, vidéos) est conservé,
// réutilisé quand une question proche revient, et exportable pour entraîner d'autres modèles.
// Aucun identifiant d'utilisateur ni de conversation n'est enregistré : uniquement du savoir public.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const STOP = new Set("le la les un une des du de et ou en au aux ce ces est sont que qui quoi pour par sur dans avec sans plus tout tous the and for what who how you are tu connais connait cherche trouve parle moi toi".split(" "));
const toks = (s) => [...new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w)))];
const keyOf = (q) => toks(q).sort().join(" ");
const PERSONAL = /@|\b\d{6,}\b|\b(mon|ma|mes)\s+(mot de passe|adresse|numero|telephone|compte bancaire|iban)\b/i;

function create({ dir, mirror = null, logger = console, max = 20000 } = {}) {
  const file = path.join(dir, "knowledge.jsonl");
  const items = new Map();   // key → enregistrement
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file)) for (const line of fs.readFileSync(file, "utf8").split("\n")) { if (!line.trim()) continue; try { const r = JSON.parse(line); if (r?.key) { r._t = new Set(toks(r.query)); items.set(r.key, r); } } catch { /* ligne abîmée ignorée */ } }
  } catch (e) { logger.warn?.({ err: String(e?.message || e) }, "mémoire de connaissances : lecture impossible"); }

  const persist = (rec) => {
    try { const { _t, ...clean } = rec; fs.appendFileSync(file, `${JSON.stringify(clean)}\n`); } catch (e) { logger.warn?.({ err: String(e?.message || e) }, "mémoire de connaissances : écriture impossible"); }
    if (mirror) Promise.resolve().then(() => mirror((({ _t, ...c }) => c)(rec))).catch(() => {});   // copie durable (ex. Supabase), jamais bloquante
  };

  /** Enregistre ce qui vient d'être appris. Ne garde que du savoir public (pas de données personnelles). */
  function learn({ query, kind = "keywords", answer = null, facts = [], sources = [], videos = [], channel = null, lang = "fr" }) {
    const q = String(query || "").trim();
    if (!q || q.length > 120 || PERSONAL.test(q) || !sources.length) return null;
    const key = keyOf(q); if (!key) return null;
    const now = new Date().toISOString(), old = items.get(key);
    const rec = {
      id: crypto.createHash("sha1").update(key).digest("hex").slice(0, 16), key, query: q, kind, lang,
      facts: facts.slice(0, 8).map((f) => String(f).slice(0, 700)),
      answer: answer && String(answer).length >= 80 ? String(answer).slice(0, 2500) : (old?.answer || null),
      sources: sources.slice(0, 12).map((s) => ({ name: String(s.name || "").slice(0, 160), url: s.url })),
      videos: videos.slice(0, 4).map((v) => ({ title: v.title, url: v.url, channel: v.channel || null })),
      channel: channel ? { name: channel.name, url: channel.url } : (old?.channel || null),
      createdAt: old?.createdAt || now, updatedAt: now, hits: old?.hits || 0, learned: (old?.learned || 0) + 1
    };
    rec._t = new Set(toks(q));
    if (items.size >= max && !old) { const worst = [...items.values()].sort((a, b) => (a.hits - b.hits) || (a.updatedAt < b.updatedAt ? -1 : 1))[0]; if (worst) items.delete(worst.key); }
    items.set(key, rec); persist(rec);
    return rec;
  }

  /** Cherche ce qu'Exaucé sait déjà sur un sujet (exact, puis proche). */
  function recall(query, { limit = 2 } = {}) {
    const q = String(query || "").trim(), key = keyOf(q);
    if (!key || !items.size) return null;
    const qt = new Set(toks(q)), scored = [];
    for (const r of items.values()) {
      let s = 0;
      if (r.key === key) s = 10;
      else { const inter = [...qt].filter((w) => r._t.has(w)).length, uni = new Set([...qt, ...r._t]).size; s = uni ? (inter / uni) * 6 : 0; if (inter < Math.min(2, qt.size)) s = 0; }
      if (s >= 3.6) scored.push({ r, s });
    }
    const top = scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.r);
    if (!top.length) return null;
    for (const r of top) r.hits++;
    const hours = Number(process.env.KNOWLEDGE_FAST_HOURS || 6);   // savoir très récent et complet : pas besoin de refaire la recherche
    const fresh = top[0].key === key && top[0].facts.length >= 2 && Date.now() - Date.parse(top[0].updatedAt) < hours * 3600e3;
    const lines = top.map((r, i) => `- (appris le ${r.updatedAt.slice(0, 10)}) « ${r.query} » : ${(r.facts.slice(0, fresh && i === 0 ? 7 : 3).join(" | ") || r.answer || "").slice(0, fresh && i === 0 ? 3200 : 900)}`);
    return {
      context: `[MÉMOIRE D'EXAUCÉ — connaissances apprises lors de recherches précédentes, parfois anciennes : à confirmer avec le dossier de recherche]\n${lines.join("\n")}`,
      sources: top.flatMap((r) => r.sources.slice(0, 5)), videos: top.flatMap((r) => r.videos), fresh, items: top
    };
  }

  const all = () => [...items.values()].map(({ _t, ...c }) => c);
  const stats = () => { const a = all(); return { entries: a.length, withAnswer: a.filter((x) => x.answer).length, sources: a.reduce((n, x) => n + x.sources.length, 0), hits: a.reduce((n, x) => n + x.hits, 0), newest: a.map((x) => x.updatedAt).sort().pop() || null, file }; };
  /** format « jsonl » : enregistrements bruts · « sft » : paires question/réponse prêtes pour l'entraînement */
  function* exportLines(format = "jsonl") {
    for (const r of all()) {
      if (format === "sft") { if (r.answer) yield JSON.stringify({ messages: [{ role: "user", content: r.query }, { role: "assistant", content: r.answer }], sources: r.sources.map((s) => s.url), updatedAt: r.updatedAt }); }
      else yield JSON.stringify(r);
    }
  }
  return { learn, recall, all, stats, exportLines };
}

module.exports = { create, keyOf };
