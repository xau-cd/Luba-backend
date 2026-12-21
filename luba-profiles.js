"use strict";

// Trois niveaux de traitement. Les plafonds de tokens ne sont PAS touchés ici :
// on ne règle que l'effort de réflexion, la durée et la consigne.
//   simple   : discussion, aide, recherche simple            → rapide
//   standard : recherche avancée, personnes, vidéos, analyse → gpt-oss-120b (gratuit), effort moyen
//   lourd    : mathématiques, code, sites (duo de modèles)   → effort élevé, durée bornée
const LEVEL = Object.freeze({ SIMPLE: "simple", STANDARD: "standard", HEAVY: "lourd" });

const PROFILES = Object.freeze({
  simple:   Object.freeze({ effort: "medium",    totalMs: 75000,  prompt: "" }),
  standard: Object.freeze({ effort: "medium", totalMs: 120000, prompt: "[ANALYSE] Si la demande porte sur une personne, une chose peu connue, des vidéos ou des faits à vérifier, utilise les outils de recherche disponibles AVANT de répondre. Ne devine pas qui est quelqu'un : si les résultats ne permettent pas de l'identifier, dis-le et demande une précision." }),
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

module.exports = { LEVEL, PROFILES, levelFor, applyEffort };
