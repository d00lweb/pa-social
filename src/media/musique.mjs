// Musique d'un Reel (14/12/2026) : un titre du catalogue de Meta, pris selon l'ambiance du sujet, jamais un des
// derniers utilisés. Le fichier est téléchargé le temps du montage : aucun fichier audio dans ce dépôt.
import { readFileSync } from 'node:fs';
import { fromRoot } from '../core/config.mjs';
import { sansSecret } from '../core/errors.mjs';

const REGLAGES = () => JSON.parse(readFileSync(fromRoot('config/reels.json'), 'utf8')).musique ?? {};
const MARGE_S = 6; // le morceau dépasse la vidéo : le montage choisit son passage le plus plein
const ESSAIS = 4;

// Les titres déjà pris par les derniers Reels publiés (du plus récent au plus ancien)
export function musiquesRecentes(history = [], n = REGLAGES().nePasReprendre ?? 10) {
  return history.filter((e) => e.channel === 'instagram' && e.format === 'reel' && e.reel?.musique?.id)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, n).map((e) => String(e.reel.musique.id));
}

const melange = (liste, hasard) => liste.map((x) => [hasard(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

// Un titre de fête, d'enfant ou de gag ne va sur aucun article (« Happy Birthday Kids Quirky », essai du 14/12/2026)
const plat = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const titreExclu = (titre, mots = []) => { const t = plat(titre).split(/[^a-z0-9]+/); return mots.some((m) => t.includes(plat(m))); };

// Les titres possibles (fonction pure) : assez longs, ni exclus ni déjà pris, sans mot écarté dans le titre
export function candidates(titres = [], { duree, prises = [], exclues = [], motsExclus = [] }) {
  const non = new Set([...prises, ...exclues].map(String));
  const vus = new Set();
  return titres.filter((a) => {
    const id = String(a?.audio_id ?? '');
    if (!id || non.has(id) || vus.has(id) || !(a.duration_in_ms / 1000 >= duree + MARGE_S) || titreExclu(a.title, motsExclus)) return false;
    vus.add(id);
    return true;
  });
}

// { id, titre, artiste, buffer } ou null (pas de musique : pas de Reel, le carrousel part)
export async function choisirMusique({ graph, ambiance = 'calme', duree, prises = [], telecharger = telechargerAudio, hasard = Math.random, log = console.log }) {
  const r = REGLAGES();
  const recherches = melange(r.recherches?.[ambiance] ?? r.recherches?.calme ?? [], hasard);
  let essais = 0;
  for (const q of recherches) {
    let titres;
    try { titres = await graph.musiques(q); } catch (e) { log(`   Musique : recherche « ${q} » en échec (${sansSecret(e.message).slice(0, 160)})`); continue; }
    for (const a of melange(candidates(titres, { duree, prises, exclues: r.exclues ?? [], motsExclus: r.motsExclus ?? [] }), hasard)) {
      if (essais++ >= ESSAIS) return null;
      try {
        const detail = await graph.musique(a.audio_id);
        if (!detail?.download_url) continue;
        const buffer = await telecharger(detail.download_url);
        if (buffer?.length > 50_000) return { id: String(a.audio_id), titre: a.title ?? '', artiste: a.display_artist ?? '', buffer };
      } catch (e) {
        log(`   Musique : « ${a.title} » illisible (${sansSecret(e.message).slice(0, 160)})`);
      }
    }
  }
  return null;
}

async function telechargerAudio(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`téléchargement ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
