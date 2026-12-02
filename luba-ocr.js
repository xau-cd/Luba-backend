"use strict";
// ================================================================================
// luba-ocr.js — Lecture du texte et des nombres dans les IMAGES et les PDF SCANNÉS (OCR local, gratuit)
//
// Moteur : binaire système `tesseract` (+ `pdftoppm` de poppler-utils pour rasteriser les pages PDF).
// Aucune API externe, aucune clé. Aucun code des fichiers analysés n'est exécuté ; les chemins passés aux
// programmes sont toujours générés ici (jamais fournis par l'utilisateur) et il n'y a pas de shell (execFile).
//
// Garanties de fluidité :
//   • une seule lecture OCR à la fois par défaut (OCR_CONCURRENCY) : le serveur reste réactif ;
//   • délai maximal par image (OCR_TIMEOUT_MS) et budget global par PDF (OCR_PDF_BUDGET_MS) ;
//   • nombre de pages OCR par PDF borné (OCR_MAX_PDF_PAGES) ;
//   • si Tesseract n'est pas installé, le module le DIT (available:false) : l'appelant garde son ancien chemin.
//
// Filtrage : on ne garde que les mots reconnus avec assez de confiance et contenant au moins une lettre ou un
// chiffre — le bruit (taches, traits, ombres) est écarté. Si rien ne reste → hasText:false.
// ================================================================================

const { execFile } = require("child_process");
const fsp = require("fs").promises;
const os = require("os");
const path = require("path");
const crypto = require("crypto");

let sharp = null;
try { sharp = require("sharp"); } catch { sharp = null; }

const num = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
const CFG = {
  BIN: process.env.TESSERACT_BIN || "tesseract",
  PDFTOPPM: process.env.PDFTOPPM_BIN || "pdftoppm",
  LANGS: process.env.OCR_LANGS || "fra+eng",
  PSM: String(Math.floor(num("OCR_PSM", 3))),
  MIN_CONF: num("OCR_MIN_CONF", 45),
  MIN_CHARS: num("OCR_MIN_CHARS", 2),
  TIMEOUT_MS: num("OCR_TIMEOUT_MS", 45000),
  PDF_BUDGET_MS: num("OCR_PDF_BUDGET_MS", 90000),
  MAX_PDF_PAGES: Math.floor(num("OCR_MAX_PDF_PAGES", 15)),
  PDF_DPI: Math.floor(num("OCR_PDF_DPI", 150)),            // 150 = ~20 % plus rapide que 200, texte courant toujours lisible
  PDFINFO: process.env.PDFINFO_BIN || "pdfinfo",
  CONCURRENCY: Math.floor(num("OCR_CONCURRENCY", Math.min(2, Math.max(1, os.cpus().length - 1)))),   // 1 sur un serveur à 1 cœur ; 2 si plusieurs cœurs
  MAX_IMG_WIDTH: num("OCR_MAX_IMG_WIDTH", 2200),
  MAX_PIXELS: num("OCR_MAX_PIXELS", 100e6),
};

// ---------- file d'attente (limite de concurrence) ----------
let running = 0;
const waiting = [];
function limit(fn) {
  return new Promise((resolve, reject) => {
    const go = () => {
      running++;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; const next = waiting.shift(); if (next) next(); });
    };
    if (running < CFG.CONCURRENCY) go(); else waiting.push(go);
  });
}

function run(cmd, args, { timeout = CFG.TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, OMP_THREAD_LIMIT: "1" } },
      (error, stdout, stderr) => {
        if (error) { error.stderr = String(stderr || ""); return reject(error); }
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      });
  });
}

// ---------- détection de Tesseract (mise en cache) ----------
let detected = null, detectedAt = 0;
async function detect() {
  if (detected && (detected.available || Date.now() - detectedAt < 5 * 60e3)) return detected;
  try {
    const { stdout, stderr } = await run(CFG.BIN, ["--list-langs"], { timeout: 10000 });
    const have = new Set(String(stdout || stderr).split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[a-z_]{3,12}$/i.test(s) && s !== "osd"));
    const wanted = CFG.LANGS.split("+").map((s) => s.trim()).filter(Boolean);
    let langs = wanted.filter((l) => have.has(l));
    if (!langs.length && have.has("eng")) langs = ["eng"];
    detected = langs.length ? { available: true, langs: langs.join("+") } : { available: false, reason: "aucune langue OCR installée" };
  } catch (e) {
    detected = { available: false, reason: e && e.code === "ENOENT" ? "tesseract non installé" : `tesseract inutilisable (${String(e && e.message).slice(0, 80)})` };
  }
  detectedAt = Date.now();
  return detected;
}
const isAvailable = async () => (await detect()).available;

// ---------- préparation de l'image (niveaux de gris, contraste, taille utile) ----------
async function prepareImage(buf) {
  if (!sharp) return { buf, ext: "img" };
  try {
    const meta = await sharp(buf, { failOn: "none", limitInputPixels: CFG.MAX_PIXELS }).metadata();
    let p = sharp(buf, { failOn: "none", limitInputPixels: CFG.MAX_PIXELS }).rotate().grayscale().normalize();
    const w = meta.width || 0;
    if (w && w < 1200) p = p.resize({ width: Math.min(2400, w * 2), kernel: "lanczos3" });
    else if (w > CFG.MAX_IMG_WIDTH) p = p.resize({ width: CFG.MAX_IMG_WIDTH });   // photos de téléphone : inutile de lire 4000 px
    return { buf: await p.png().toBuffer(), ext: "png" };
  } catch { return { buf, ext: "img" }; }
}

// ---------- lecture TSV → texte filtré ----------
const ALNUM = /[\p{L}\p{N}]/u;
function parseTsv(tsv, minConf = CFG.MIN_CONF) {
  const lines = new Map(); // clé de ligne → { block, par, words[] }
  let words = 0, confSum = 0;
  for (const row of String(tsv || "").split(/\r?\n/)) {
    const c = row.split("\t");
    if (c.length < 12 || c[0] !== "5") continue;
    const conf = parseFloat(c[10]);
    const text = c.slice(11).join("\t").trim();
    if (!text || !Number.isFinite(conf) || conf < minConf || !ALNUM.test(text)) continue;
    if (text.length === 1 && !/\d/.test(text) && conf < 70) continue; // lettres isolées douteuses = bruit
    const key = `${c[1]}-${c[2]}-${c[3]}-${c[4]}`;
    if (!lines.has(key)) lines.set(key, { block: `${c[1]}-${c[2]}`, par: c[3], words: [] });
    lines.get(key).words.push(text);
    words++; confSum += conf;
  }
  let out = "", prevBlock = null, prevPar = null;
  for (const l of lines.values()) {
    if (out) out += (l.block !== prevBlock || l.par !== prevPar) ? "\n\n" : "\n";
    out += l.words.join(" ");
    prevBlock = l.block; prevPar = l.par;
  }
  const text = out.trim();
  const alnum = (text.match(/[\p{L}\p{N}]/gu) || []).length;
  return { text, words, confidence: words ? Math.round(confSum / words) : 0, hasText: words > 0 && alnum >= CFG.MIN_CHARS };
}

// ---------- OCR d'un fichier image déjà sur disque ----------
async function ocrFile(file, langs) {
  const { stdout } = await limit(() => run(CFG.BIN, [file, "stdout", "-l", langs, "--psm", CFG.PSM, "--oem", "1", "tsv"]));
  return parseTsv(stdout);
}

async function withTmp(fn) {
  const dir = path.join(os.tmpdir(), `luba-ocr-${crypto.randomBytes(8).toString("hex")}`);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try { return await fn(dir); } finally { fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/** OCR d'une image (Buffer). → { available, hasText, text, words, confidence } ou { available:false, reason } ou { error } */
async function ocrImage(buffer) {
  const d = await detect();
  if (!d.available) return { available: false, reason: d.reason };
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { available: true, hasText: false, text: "", words: 0, confidence: 0 };
  try {
    const prep = await prepareImage(buffer);
    return await withTmp(async (dir) => {
      const f = path.join(dir, `in.${prep.ext}`);
      await fsp.writeFile(f, prep.buf);
      return { available: true, ...(await ocrFile(f, d.langs)) };
    });
  } catch (e) {
    return { available: true, error: e && e.killed ? "lecture trop longue" : "lecture impossible", hasText: false, text: "" };
  }
}

/**
 * OCR de pages d'un PDF scanné. pages : tableau de numéros (1…) ou null = premières pages jusqu'à la limite.
 * → { available, pages:[{page,text}], truncated } ou { available:false, reason }
 */
async function ocrPdf(buffer, pages = null) {
  const d = await detect();
  if (!d.available) return { available: false, reason: d.reason };
  let list = (pages ? pages.slice() : Array.from({ length: CFG.MAX_PDF_PAGES }, (_, i) => i + 1)).filter((p) => Number.isInteger(p) && p > 0);
  const truncated0 = list.length > CFG.MAX_PDF_PAGES;
  list = list.slice(0, CFG.MAX_PDF_PAGES);
  const deadline = Date.now() + CFG.PDF_BUDGET_MS;
  return withTmp(async (dir) => {
    const pdf = path.join(dir, "in.pdf");
    await fsp.writeFile(pdf, buffer);
    if (!pages) {                                   // nombre de pages connu → pas de tentatives inutiles
      try { const n = parseInt(/^Pages:\s+(\d+)/m.exec((await run(CFG.PDFINFO, [pdf], { timeout: 10000 })).stdout)?.[1], 10); if (n > 0) list = list.filter((p) => p <= n); } catch { /* pdfinfo absent : on tente quand même */ }
    }
    let budgetHit = false, missingTool = false;
    const results = await Promise.all(list.map(async (p) => {
      if (Date.now() > deadline) { budgetHit = true; return null; }
      const base = path.join(dir, `p${p}`);
      try {
        await run(CFG.PDFTOPPM, ["-r", String(CFG.PDF_DPI), "-gray", "-png", "-f", String(p), "-l", String(p), "-singlefile", pdf, base], { timeout: CFG.TIMEOUT_MS });
      } catch (e) { if (e && e.code === "ENOENT") missingTool = true; return null; }
      try {
        if (Date.now() > deadline) { budgetHit = true; return null; }
        const r = await ocrFile(`${base}.png`, d.langs);
        return r.hasText ? { page: p, text: r.text } : null;
      } catch { return null; } finally { fsp.rm(`${base}.png`, { force: true }).catch(() => {}); }
    }));
    if (missingTool) return { available: false, reason: "pdftoppm non installé" };
    return { available: true, pages: results.filter(Boolean).sort((a, b) => a.page - b.page), truncated: truncated0 || budgetHit };
  });
}

module.exports = { isAvailable, ocrImage, ocrPdf, parseTsv, config: CFG };
