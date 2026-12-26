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

// ——— Réseaux sociaux : API publiques sans clé, « au mieux » (certaines plateformes bloquent les serveurs : on retombe alors sur les moteurs) ———
const html = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36", "Accept-Language": "fr,en;q=0.8", ...headers }, signal: AbortSignal.timeout(4500) });
  return r.ok ? r.text() : null;
};
const kfmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} k` : String(n ?? "?"));
async function reddit(h) {
  const d = (await j(`https://www.reddit.com/user/${encodeURIComponent(h)}/about.json`))?.data;
  if (d?.name) return { title: `u/${d.name} · Reddit`, url: `https://www.reddit.com/user/${d.name}`, text: cut(`Profil Reddit u/${d.name} : ${kfmt(d.link_karma + d.comment_karma)} de karma, compte créé en ${new Date(d.created_utc * 1000).getFullYear()}. ${d.subreddit?.public_description || ""}`, 400) };
  const s = (await j(`https://www.reddit.com/r/${encodeURIComponent(h)}/about.json`))?.data;
  return s?.display_name ? { title: `r/${s.display_name} · Reddit`, url: `https://www.reddit.com/r/${s.display_name}`, text: cut(`Communauté Reddit r/${s.display_name} : ${kfmt(s.subscribers)} membres. ${s.public_description || ""}`, 400) } : null;
}
async function bluesky(h) {
  const actor = h.includes(".") ? h : `${h}.bsky.social`;
  const d = await j(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`);
  return d?.handle ? { title: `${d.displayName || d.handle} (@${d.handle}) · Bluesky`, url: `https://bsky.app/profile/${d.handle}`, text: cut(`Profil Bluesky @${d.handle} : ${d.description || ""} ${kfmt(d.followersCount)} abonnés, ${d.postsCount} publications.`, 500) } : null;
}
async function hackernews(h) {
  const d = await j(`https://hacker-news.firebaseio.com/v0/user/${encodeURIComponent(h)}.json`);
  return d?.id ? { title: `${d.id} · Hacker News`, url: `https://news.ycombinator.com/user?id=${d.id}`, text: cut(`Utilisateur Hacker News ${d.id} : ${d.karma} de karma. ${String(d.about || "").replace(/<[^>]+>/g, " ")}`, 400) } : null;
}
async function devto(h) {
  const d = await j(`https://dev.to/api/users/by_username?url=${encodeURIComponent(h)}`);
  return d?.username ? { title: `${d.name} (@${d.username}) · DEV`, url: `https://dev.to/${d.username}`, text: cut(`Profil DEV @${d.username} — ${d.name}. ${d.summary || ""}`, 400) } : null;
}
async function telegram(h) {
  const t = await html(`https://t.me/${encodeURIComponent(h)}`);
  const title = t?.match(/<meta property="og:title" content="([^"]*)"/)?.[1], desc = t?.match(/<meta property="og:description" content="([^"]*)"/)?.[1];
  return title && !/^Telegram: Contact/i.test(title) ? { title: `${title} · Telegram`, url: `https://t.me/${h}`, text: cut(`Canal ou compte Telegram « ${title} » : ${desc || ""}`, 400) } : null;
}
async function instagram(h) {
  const d = (await j(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(h)}`, { "x-ig-app-id": "936619743392459" }))?.data?.user;
  return d?.username ? { title: `${d.full_name || d.username} (@${d.username}) · Instagram`, url: `https://www.instagram.com/${d.username}/`, text: cut(`Profil Instagram @${d.username}${d.is_verified ? " (certifié)" : ""} : ${d.biography || ""} ${kfmt(d.edge_followed_by?.count)} abonnés, ${d.edge_owner_to_timeline_media?.count ?? "?"} publications.`, 500) } : null;
}
async function tiktok(h) {
  const t = await html(`https://www.tiktok.com/@${encodeURIComponent(h)}`);
  const m = t?.match(/"uniqueId":"([^"]+)","nickname":"([^"]*)"[\s\S]{0,400}?"signature":"([^"]*)"/), f = t?.match(/"followerCount":(\d+)/);
  return m ? { title: `${m[2]} (@${m[1]}) · TikTok`, url: `https://www.tiktok.com/@${m[1]}`, text: cut(`Profil TikTok @${m[1]} — ${m[2]}. ${m[3]} ${f ? `${kfmt(+f[1])} abonnés.` : ""}`, 500) } : null;
}
async function xcom(h) {
  const t = await html(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(h)}`);
  const sn = t?.match(/"screen_name":"([^"]+)"/)?.[1], name = t?.match(/"name":"([^"]+)"/)?.[1], desc = t?.match(/"description":"([^"]*)"/)?.[1], fol = t?.match(/"followers_count":(\d+)/)?.[1];
  return sn ? { title: `${name || sn} (@${sn}) · X`, url: `https://x.com/${sn}`, text: cut(`Profil X @${sn}${name ? ` — ${name}` : ""}. ${desc || ""} ${fol ? `${kfmt(+fol)} abonnés.` : ""}`, 500) } : null;
}
const SOCIAL = [["reddit", reddit], ["bsky", bluesky], ["ycombinator", hackernews], ["dev.to", devto], ["t.me", telegram], ["instagram", instagram], ["tiktok", tiktok], ["x.com", xcom], ["twitter", xcom]];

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
  const lower = [...new Set(hs.map((h) => h.toLowerCase()))].slice(0, 2);
  for (const [key, fn] of SOCIAL) if (wants(key)) jobs.push(...lower.map(fn));   // seulement si l'utilisateur cite la plateforme
  const res = (await Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => null)))).flat().filter(Boolean);
  const seen = new Set();
  return res.filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, 8).map((r) => ({ ...r, direct: true }));
}

module.exports = { probe, handlesOf };
