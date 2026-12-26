"use strict";

// Trois niveaux de traitement. Les plafonds de tokens ne sont PAS touchés ici :
// on ne règle que l'effort de réflexion, la durée et la consigne.
//   simple   : discussion, aide, recherche simple            → rapide
//   standard : recherche avancée, personnes, vidéos, analyse → gpt-oss-120b (gratuit), effort moyen
//   lourd    : mathématiques, code, sites (duo de modèles)   → effort élevé, durée bornée
const LEVEL = Object.freeze({ SIMPLE: "simple", STANDARD: "standard", HEAVY: "lourd" });

const PROFILES = Object.freeze({
  simple:   Object.freeze({ effort: "medium", totalMs: 75000,  prompt: "[RÉPONSE SIMPLE] Lis chaque mot avant de répondre : repère les dates (hier, aujourd'hui, demain), les négations et les pièges. Une action passée ne change pas une quantité donnée au présent. Réponds directement, brièvement, au format demandé." }),
  standard: Object.freeze({ effort: "medium", totalMs: 120000, prompt: "[ANALYSE] Si la demande porte sur une personne, une marque, une chose peu connue, des vidéos ou des faits à vérifier, appuie-toi sur le dossier de recherche fourni et sur les outils de recherche AVANT de répondre. Ne devine jamais qui est quelqu'un : si plusieurs personnes portent ce nom, présente les plus probables et demande laquelle. Écris les noms en gras dans la phrase, sans retour à la ligne avant ni après." }),
  lourd:    Object.freeze({ effort: "high",   totalMs: 180000, prompt: "" })
});

const STANDARD_INTENTS = new Set(["PERSONNE", "VIDEO", "ACTUALITE", "DOCUMENT", "FINANCE", "SPORT"]);
// Texte sans accents, en minuscules.
const STANDARD_RE = /\b(tu\s+connais|connais[- ]tu|qui\s+est|c'?est\s+qui|do\s+you\s+know|who\s+is|(trouve|cherche|montre)\w*[^.!?\n]{0,60}\b(videos?|youtube|tiktok|clips?)|recherche\s+(avancee|approfondie|detaillee|complete)|analyse\w*|compare\w*|comparaison|resume[rz]?|synthese|enquete)\b/;

const normalize = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'").toLowerCase();

function levelFor({ message = "", intent = "", mode = "single", reason = "", hasImages = false, hasDocs = false, live = false } = {}) {
  if (live) return LEVEL.SIMPLE;                       // la voix reste immédiate
  if (mode === "dual") return LEVEL.HEAVY;
  if (hasImages || hasDocs || reason === "research" || STANDARD_INTENTS.has(intent)) return LEVEL.STANDARD;
  if (STANDARD_RE.test(normalize(message))) return LEVEL.STANDARD;
  if (String(message).length > 1500) return LEVEL.STANDARD;
  return LEVEL.SIMPLE;
}

// reasoning_effort n'est accepté que par les modèles gpt-oss : on ne l'envoie à aucun autre (évite les erreurs 400).
function applyEffort(chain, level) {
  const effort = (PROFILES[level] || PROFILES.simple).effort;
  return chain.map((pc) => (/gpt-oss/i.test(pc.model || "") ? { ...pc, reasoningEffort: effort } : pc));
}

// Salutations, remerciements, petites phrases : réponse immédiate (modèle le plus rapide, effort minimal, relais après 3,5 s sans réponse).
const INSTANT_RE = /^(salut|bonjour|bonsoir|coucou|hello|hey|hi|yo|slt|cc|wesh|merci|ok|okay|oui|non|d'?accord|super|cool|top|genial|parfait|bravo|ca va|comment (ca|vas)|tu vas bien|a bientot|bye|au revoir|bonne (nuit|journee|soiree)|quoi de neuf)\b[^?]{0,40}\??$/;
function isInstant(message = "", intent = "") {
  const n = normalize(message).trim().replace(/[!.¡]+$/g, "");
  if (!n || n.length > 60 || /\d/.test(n)) return false;
  return intent === "SMALLTALK" || INSTANT_RE.test(n);
}
/** Modèle le plus rapide en tête, réflexion minimale. */
function applyInstant(chain) {
  const fast = (pc) => /gpt-oss-20b|flash-lite|8b/i.test(pc.model || "");
  return [...chain].sort((a, b) => fast(b) - fast(a)).map((pc) => (/gpt-oss/i.test(pc.model || "") ? { ...pc, reasoningEffort: "low" } : pc));
}

module.exports = { LEVEL, PROFILES, levelFor, applyEffort, isInstant, applyInstant };
