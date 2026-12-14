// Résultat d'un article sur les réseaux où il est déjà sorti (14/12/2026) : sert à choisir, parmi les anciens
// de la file, celui qui passe d'abord. Par réseau et par format (une photo ne se compare pas à un lien), la
// mesure à un jour rapportée à la médiane des derniers posts ; on garde le meilleur rapport. Fonction pure.
const METRIQUE = { instagram: 'portee', facebook: 'vues', threads: 'vues' };
const MINIMUM = 5; // en dessous, la médiane ne veut rien dire
const mediane = (t) => { const s = [...t].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

export function scoresAilleurs(mesures = [], { recents = 60 } = {}) {
  const groupes = {};
  for (const m of Array.isArray(mesures) ? mesures : []) {
    const v = m?.[METRIQUE[m?.channel]];
    if (m?.jalon !== 1 || typeof v !== 'number' || !m.guid) continue;
    (groupes[`${m.channel}|${m.format ?? ''}`] ??= []).push({ guid: m.guid, v, le: String(m.publieLe ?? '') });
  }
  const scores = {};
  for (const liste of Object.values(groupes)) {
    liste.sort((a, b) => a.le.localeCompare(b.le));
    const derniers = liste.slice(-recents);
    const ref = mediane(derniers.map((x) => x.v));
    if (derniers.length < MINIMUM || !ref) continue;
    for (const { guid, v } of liste) scores[guid] = Math.max(scores[guid] ?? 0, Math.round((v / ref) * 100) / 100);
  }
  return scores;
}
