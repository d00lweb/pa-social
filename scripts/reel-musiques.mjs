// Musiques des Reels : ce que propose la bibliothèque de Meta, pour préparer une écoute par la rédaction.
// Rien n'est choisi ici : un morceau n'entre dans « approuvees » (config/reels.json) qu'après avoir été écouté.
//   node --env-file=.env scripts/reel-musiques.mjs "breaking news" "documentary"   les morceaux trouvés pour ces mots
//   node --env-file=.env scripts/reel-musiques.mjs                                 les morceaux validés : encore proposés ?
import { createGraph } from '../src/channels/meta-graph.mjs';
import { musiquesApprouvees, musiqueApprouvee } from '../src/media/musique.mjs';

const sansSecret = (s) => String(s ?? '').replace(/[A-Za-z0-9_\-|]{30,}/g, '<masqué>').slice(0, 200);
if (!process.env.IG_TOKEN) throw new Error('jeton Instagram absent (IG_TOKEN)');
const graph = createGraph({ userId: process.env.IG_USER_ID, token: process.env.IG_TOKEN, version: process.env.GRAPH_VERSION });
const mots = process.argv.slice(2);
const ligne = (a) => `${a.audio_id} | ${a.title ?? ''} | ${a.display_artist ?? ''} | ${Math.round((a.duration_in_ms ?? 0) / 1000)} s`;

if (!mots.length) {
  const liste = musiquesApprouvees();
  if (!liste.length) console.log('Aucune musique validée : aucun Reel ne sort.');
  for (const m of liste) {
    const a = await graph.musique(m.id).catch((e) => ({ erreur: sansSecret(e.message) }));
    console.log(a?.download_url ? `proposée      | ${ligne(a)}` : `plus proposée | ${m.id} | ${m.titre} | ${m.artiste}${a?.erreur ? ` (${a.erreur})` : ''}`);
  }
} else {
  const vus = new Set();
  for (const q of mots) {
    const titres = await graph.musiques(q).catch((e) => { console.log(`« ${q} » : recherche en échec (${sansSecret(e.message)})`); return []; });
    console.log(`« ${q} » : ${titres.length} morceau(x)`);
    for (const a of titres) {
      if (vus.has(a.audio_id)) continue;
      vus.add(a.audio_id);
      console.log(`  ${ligne(a)}${musiqueApprouvee(a.audio_id) ? ' | validée' : ''}`);
    }
  }
}
