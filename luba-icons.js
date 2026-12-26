"use strict";
// Logos intégrés (SVG en data-URI) : ils s'affichent toujours, même si le site bloque son favicon ou si le réseau est lent.
// Dessins simplifiés des marques ; pour des logos officiels, remplace simplement le SVG correspondant ci-dessous.
const svg = (body, bg = "none") => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${bg === "none" ? "" : bg}${body}</svg>`).toString("base64")}`;
const ICONS = {
  "linkedin.com": svg('<circle cx="29" cy="28" r="7" fill="#fff"/><rect x="22" y="40" width="14" height="38" fill="#fff"/><path d="M42 40h13v6c3-5 8-7 14-7 12 0 16 8 16 19v20H71V60c0-6-2-9-7-9s-8 3-8 10v17H42z" fill="#fff"/>', '<rect width="100" height="100" rx="18" fill="#0A66C2"/>'),
  "x.com": svg('<path d="M28 26L72 74M72 26L28 74" stroke="#000" stroke-width="8" stroke-linecap="round"/><path d="M28 26L72 74" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".9"/>', '<circle cx="50" cy="50" r="50" fill="#fff"/>'),
  "twitter.com": null,
  "instagram.com": svg('<rect x="22" y="22" width="56" height="56" rx="16" fill="none" stroke="#fff" stroke-width="7"/><circle cx="50" cy="50" r="13" fill="none" stroke="#fff" stroke-width="7"/><circle cx="67" cy="33" r="4.5" fill="#fff"/>', '<defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#FEDA75"/><stop offset=".35" stop-color="#FA7E1E"/><stop offset=".6" stop-color="#D62976"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs><rect width="100" height="100" rx="24" fill="url(#g)"/>'),
  "facebook.com": svg('<path d="M55 96V58h13l2-15H55v-9c0-4 1-7 7-7h8V14c-1 0-6-1-12-1-12 0-19 7-19 20v10H28v15h11v38z" fill="#fff"/>', '<circle cx="50" cy="50" r="50" fill="#1877F2"/>'),
  "tiktok.com": svg('<path d="M55 22v38a10 10 0 1 1-10-10" fill="none" stroke="#25F4EE" stroke-width="9" transform="translate(-3 -2)"/><path d="M55 22v38a10 10 0 1 1-10-10" fill="none" stroke="#FE2C55" stroke-width="9" transform="translate(3 2)"/><path d="M55 22v38a10 10 0 1 1-10-10M55 22c2 10 9 15 18 15" fill="none" stroke="#fff" stroke-width="9"/>', '<rect width="100" height="100" rx="22" fill="#000"/>'),
  "reddit.com": svg('<ellipse cx="50" cy="58" rx="26" ry="19" fill="#fff"/><circle cx="26" cy="46" r="7" fill="#fff"/><circle cx="74" cy="46" r="7" fill="#fff"/><circle cx="40" cy="55" r="5" fill="#FF4500"/><circle cx="60" cy="55" r="5" fill="#FF4500"/><path d="M39 67c6 5 16 5 22 0" stroke="#FF4500" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="68" cy="26" r="6" fill="#fff"/><path d="M50 40l4-14 14 3" stroke="#fff" stroke-width="4" fill="none"/>', '<circle cx="50" cy="50" r="50" fill="#FF4500"/>'),
  "spotify.com": svg('<path d="M24 38c18-6 38-4 54 5M27 52c15-5 31-3 45 4M30 65c12-4 25-2 36 3" stroke="#000" stroke-width="7" fill="none" stroke-linecap="round"/>', '<circle cx="50" cy="50" r="50" fill="#1DB954"/>'),
  "netflix.com": svg('<path d="M30 18h12l28 58V18h12v64H70L42 24v58H30z" fill="#E50914"/>', '<rect width="100" height="100" rx="14" fill="#000"/>'),
  "t.me": svg('<path d="M20 48l60-24-10 52-18-14-9 9-2-14 28-26-35 22z" fill="#fff"/>', '<circle cx="50" cy="50" r="50" fill="#229ED9"/>'),
  "bsky.app": svg('<path d="M30 28c8 6 17 18 20 25 3-7 12-19 20-25 6-4 15-7 15 3 0 2-1 17-2 19-3 9-12 11-20 10 14 2 17 10 10 18-13 13-19-3-23-13-4 10-10 26-23 13-7-8-4-16 10-18-8 1-17-1-20-10-1-2-2-17-2-19 0-10 9-7 15-3z" fill="#fff"/>', '<rect width="100" height="100" rx="22" fill="#1185FE"/>')
};
ICONS["twitter.com"] = ICONS["x.com"];
ICONS["fb.com"] = ICONS["facebook.com"]; ICONS["spotify.link"] = ICONS["spotify.com"]; ICONS["open.spotify.com"] = ICONS["spotify.com"];
module.exports = { iconFor(domain) { const d = String(domain || "").replace(/^www\./, "").toLowerCase(); return ICONS[d] || ICONS[d.split(".").slice(-2).join(".")] || null; }, ICONS };
