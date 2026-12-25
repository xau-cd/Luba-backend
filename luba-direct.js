"use strict";
// Consultation DIRECTE de plateformes (sans clé) : un moteur de recherche ne trouve presque jamais un petit profil ou un paquet,
// mais leur adresse est prévisible (github.com/<nom>, npmjs.com/package/<nom>…). On interroge donc leurs API publiques.
const UA = "Mozilla/5.0 (compatible; ExauceBot/1.0)";
const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,38}$/;
const j = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(4500) });
  return r.ok ? r.json() : null;
};
const cut = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

const handlesOf = (q) => [...new Set([q.trim(), q.trim().replace(/\s+/g, "-"), q.trim().replace(/[\s_.-]+/g, ""), q.trim().replace(/[\s-]+/g, "_")])].filter((h) => HANDLE.test(h)).slice(0, 3);

async function github(h) {
  const gh = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const u = await j(`https://api.github.com/users/${encodeURIComponent(h)}`, gh);
  if (!u?.login) return null;
  const repos = (await j(`https://api.github.com/users/${encodeURIComponent(u.login)}/repos?sort=pushed&per_page=6`, gh)) || [];
  const list = repos.map((r) => `${r.name}${r.description ? ` (${cut(r.description, 80)})` : ""} ★${r.stargazers_count}${r.language ? ` ${r.language}` : ""}`).join(" ; ");
  return { title: `${u.name || u.login} (@${u.login}) · GitHub`, url: u.html_url, text: cut(`${u.type === "Organization" ? "Organisation" : "Profil"} GitHub @${u.login}${u.name ? ` — ${u.name}` : ""}. ${u.bio || ""} ${u.company ? `Société : ${u.company}.` : ""} ${u.location ? `Lieu : ${u.location}.` : ""} ${u.blog ? `Site : ${u.blog}.` : ""} ${u.public_repos} dépôts publics, ${u.followers} abonnés, compte créé en ${String(u.created_at).slice(0, 4)}. ${list ? `Dépôts récents : ${list}.` : ""}`, 900) };
}
async function githubSearch(q) {
  const gh = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const [users, repos] = await Promise.all([j(`https://api.github.com/search/users?q=${encodeURIComponent(q)}+in:login+in:name&per_page=3`, gh), j(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=3`, gh)]);
  const out = [];
  for (const u of users?.items || []) out.push({ title: `@${u.login} · GitHub`, url: u.html_url, text: `Compte GitHub proche de « ${q} » : @${u.login} (${u.type}).` });
  for (const r of repos?.items || []) out.push({ title: `${r.full_name} · GitHub`, url: r.html_url, text: cut(`Dépôt ${r.full_name} : ${r.description || "sans description"} ★${r.stargazers_count} ${r.language || ""}`, 400) });
  return out;
}
async function gitlab(h) {
  const d = await j(`https://gitlab.com/api/v4/users?username=${encodeURIComponent(h)}`);
  const u = Array.isArray(d) ? d[0] : null;
  return u ? { title: `${u.name} (@${u.username}) · GitLab`, url: u.web_url, text: `Profil GitLab @${u.username} — ${u.name}.` } : null;
}
async function npm(h) {
  const d = await j(`https://registry.npmjs.org/${encodeURIComponent(h.toLowerCase())}`);
  if (!d?.name) return null;
  const v = d["dist-tags"]?.latest;
  return { title: `${d.name} · npm`, url: `https://www.npmjs.com/package/${d.name}`, text: cut(`Paquet npm ${d.name}${v ? ` v${v}` : ""} : ${d.description || ""}. Auteur(s) : ${(d.maintainers || []).map((m) => m.name).join(", ") || "?"}.`, 500) };
}
async function pypi(h) {
  const d = await j(`https://pypi.org/pypi/${encodeURIComponent(h)}/json`);
  return d?.info ? { title: `${d.info.name} · PyPI`, url: d.info.package_url, text: cut(`Paquet PyPI ${d.info.name} v${d.info.version} : ${d.info.summary || ""}. Auteur : ${d.info.author || "?"}.`, 500) } : null;
}
async function docker(h) {
  const d = await j(`https://hub.docker.com/v2/users/${encodeURIComponent(h)}/`);
  return d?.username ? { title: `${d.username} · Docker Hub`, url: `https://hub.docker.com/u/${d.username}`, text: `Compte Docker Hub ${d.username}${d.full_name ? ` — ${d.full_name}` : ""}.` } : null;
}

/** query : texte cherché · sites : domaines cités par l'utilisateur (« sur GitHub »). Ne lève jamais d'erreur. */
async function probe(query, sites = [], message = "") {
  const q = String(query || "").trim();
  const hs = handlesOf(q);
  const wants = (d) => sites.some((s) => s.includes(d));
  const identifier = hs.length > 0 && !/\s/.test(q);   // un seul mot : un nom de compte ou de paquet possible
  // Sans plateforme citée, on ne sonde que ce qui ressemble à un identifiant technique (tiret, chiffre…) ou si la demande parle de code/compte.
  const techy = /[-_.\d]/.test(q) || /\b(github|gitlab|repo|depot|dépôt|paquet|package|npm|pip|pypi|docker|projet|code|dev|developpeur|développeur|profil|compte|username|librairie|bibliotheque|bibliothèque)\b/i.test(message);
  if (!sites.length && !(identifier && techy)) return [];
  const jobs = [];
  if (identifier || wants("github")) jobs.push(...hs.map(github), githubSearch(q));
  if (identifier && wants("gitlab") || wants("gitlab")) jobs.push(...hs.map(gitlab));
  if (identifier && !sites.length || wants("npm")) jobs.push(...hs.slice(0, 2).map(npm));
  if (identifier && !sites.length || wants("pypi")) jobs.push(...hs.slice(0, 2).map(pypi));
  if (identifier && !sites.length) jobs.push(...hs.slice(0, 1).map(docker));
  const res = (await Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => null)))).flat().filter(Boolean);
  const seen = new Set();
  return res.filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, 8).map((r) => ({ ...r, direct: true }));
}

module.exports = { probe, handlesOf };
