// Musique d'un Reel : un morceau de la bibliothèque de Meta, pris dans la liste que la rédaction a validée à
// l'oreille (config/reels.json, « approuvees »), jamais un des derniers utilisés. Liste vide : pas de Reel.
// Le 14/12/2026, le choix par mots-clés a mis deux fois une chanson joyeuse sur un sujet grave : un titre ne dit
// pas ce qu'on entend. Le fichier est téléchargé le temps du montage : aucun fichier audio dans ce dépôt.
import { readFileSync } from 'node:fs';
import { fromRoot } from '../core/config.mjs';
import { sansSecret } from '../core/errors.mjs';

const MARGE_S = 6; // le morceau dépasse la vidéo : le montage choisit son passage le plus plein
const ESSAIS = 4;

// Les morceaux validés (fonction pure) : [{ id, titre, artiste }], sans doublon ; tout le reste est ignoré
export function lireApprouvees(musique) {
  const vus = new Set();
  return (Array.isArray(musique?.approuvees) ? musique.approuvees : [])
    .map((x) => (x && typeof x === 'object' ? { id: String(x.id ?? ''), titre: String(x.titre ?? ''), artiste: String(x.artiste ?? '') } : { id: String(x ?? ''), titre: '', artiste: '' }))
    .filter((x) => /^\d+$/.test(x.id) && !vus.has(x.id) && vus.add(x.id));
}

// Réglage illisible : aucune musique, donc aucun Reel (ne lève jamais, le passage le lit)
const lire = () => { try { return JSON.parse(readFileSync(fromRoot('config/reels.json'), 'utf8')).musique ?? {}; } catch { return {}; } };
const REGLAGES = lire();
const APPROUVEES = lireApprouvees(REGLAGES);
export const musiquesApprouvees = () => APPROUVEES;
export const musiqueApprouvee = (id, liste = APPROUVEES) => liste.some((a) => a.id === String(id ?? ''));

// Les morceaux déjà pris par les derniers Reels publiés (du plus récent au plus ancien)
export function musiquesRecentes(history = [], n = REGLAGES.nePasReprendre ?? 10) {
  return history.filter((e) => e.channel === 'instagram' && e.format === 'reel' && e.reel?.musique?.id)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, n).map((e) => String(e.reel.musique.id));
}

// Les morceaux possibles pour ce Reel (fonction pure). prises : du plus récent au plus ancien ; on les évite tous,
// tant qu'il reste un autre morceau (courte liste : c'est le plus ancien des derniers qui revient).
export function aPrendre(approuvees = [], prises = []) {
  const connus = new Set(approuvees.map((a) => a.id));
  const recents = [...new Set(prises.map(String).filter((id) => connus.has(id)))].slice(0, Math.max(0, approuvees.length - 1));
  return approuvees.filter((a) => !recents.includes(a.id));
}

const melange = (liste, hasard) => liste.map((x) => [hasard(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

// { id, titre, artiste, buffer } ou null (pas de musique : pas de Reel, le carrousel part)
export async function choisirMusique({ graph, duree, prises = [], approuvees = APPROUVEES, telecharger = telechargerAudio, hasard = Math.random, log = console.log }) {
  for (const a of melange(aPrendre(approuvees, prises), hasard).slice(0, ESSAIS)) {
    const nom = a.titre || a.id;
    try {
      const detail = await graph.musique(a.id);
      if (!detail?.download_url) { log(`   Musique : « ${nom} » n’est plus proposée par Meta`); continue; }
      if (!(detail.duration_in_ms / 1000 >= duree + MARGE_S)) { log(`   Musique : « ${nom} » trop courte pour cette vidéo`); continue; }
      const buffer = await telecharger(detail.download_url);
      if (buffer?.length > 50_000) return { id: a.id, titre: detail.title ?? a.titre, artiste: detail.display_artist ?? a.artiste, buffer };
    } catch (e) {
      log(`   Musique : « ${nom} » illisible (${sansSecret(e.message).slice(0, 160)})`);
    }
  }
  return null;
}

async function telechargerAudio(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`téléchargement ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
