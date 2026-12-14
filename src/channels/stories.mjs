// Partage en story (03/12/2026, décision de Rem) : rien d'automatique sur Instagram — l'API ne sait pas
// partager un post en story. Deux messages Telegram par carrousel, avec le lien direct du post :
//   1er de +25 à +70 min après la publication, 2e de +85 à +150 min, et 45 min au moins après le 1er.
// Seul le dernier carrousel compte : un nouveau clôt les partages du précédent (jamais deux articles
// entremêlés). Rien la nuit, rien rattrapé le matin. Un envoi par message, gardé 30 jours (unSeul).
import { config } from '../core/config.mjs';
import { etatDesProblemes, unSeul, nuit } from './problemes.mjs';
import { partageStory, notificationActive } from './messages.mjs';
import { envoyerMessage } from './telegram.mjs';

const MIN = 60_000;
export const FENETRES = { 1: [25, 70], 2: [85, 150] };
export const ECART_MIN = 45;
export const cle = (rang, guid) => `story${rang}:${guid}`;

// le dernier carrousel Instagram publié (un post supprimé ne compte pas)
export function dernierCarrousel(history = []) {
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e?.channel === 'instagram' && e.at && !e.supprime) return e;
  }
  return null;
}

// Ce qui est dû maintenant, sans rien envoyer (fonction pure). envoyes : clé → date ISO d'envoi.
export function aEnvoyer({ history = [], envoyes = {}, now = Date.now() }) {
  const c = dernierCarrousel(history);
  if (!c) return [];
  const age = (now - Date.parse(c.at)) / MIN;
  const out = [];
  const [d1, f1] = FENETRES[1];
  const [d2, f2] = FENETRES[2];
  if (!envoyes[cle(1, c.guid)] && age >= d1 && age <= f1) out.push({ rang: 1, seul: false, carrousel: c });
  if (!envoyes[cle(2, c.guid)] && age >= d2 && age <= f2) {
    const t1 = envoyes[cle(1, c.guid)];
    const ecart = t1 ? (now - Date.parse(t1)) / MIN : Infinity;
    // le 1er part dans ce même passage : le 2e attendra l'écart minimum
    if (!out.length && ecart >= ECART_MIN) out.push({ rang: 2, seul: !t1, carrousel: c });
  }
  return out;
}

// La prochaine heure où un message deviendra dû (ms), ou null
export function prochaineEcheance({ history = [], envoyes = {}, now = Date.now() }) {
  const c = dernierCarrousel(history);
  if (!c) return null;
  const at = Date.parse(c.at);
  const t1 = envoyes[cle(1, c.guid)];
  const heures = [];
  if (!t1 && now < at + FENETRES[1][1] * MIN) heures.push(Math.max(now, at + FENETRES[1][0] * MIN));
  // le 2e : 45 min après le 1er s'il est parti ; s'il a été abandonné (fenêtre close), dès +85 min ;
  // tant que le 1er peut encore partir, le 2e attend de le voir parti
  if (!envoyes[cle(2, c.guid)] && now < at + FENETRES[2][1] * MIN) {
    if (t1) heures.push(Math.max(now, at + FENETRES[2][0] * MIN, Date.parse(t1) + ECART_MIN * MIN));
    else if (now >= at + FENETRES[1][1] * MIN) heures.push(Math.max(now, at + FENETRES[2][0] * MIN));
  }
  const futures = heures.filter((h) => h > now);
  return futures.length ? Math.min(...futures) : null;
}

// les comptes à mentionner dans la story : ceux que Meta a acceptés sur le carrousel, le sujet d'abord
const comptesDe = (c) => (c.tags?.poses ?? []).map((t) => t.handle).filter(Boolean);

// Envoie ce qui est dû. Rend le nombre de messages partis.
// actif : le réglage « Partage en story » (coupé le 14/12/2026 : plus aucun message, plus aucune attente)
export async function partagerStories({ history, now = Date.now(), log = console.log, envoyer = envoyerMessage, actif = notificationActive('story-partage') }) {
  if (!actif) return 0;
  if (nuit(now, config.timezone)) return 0;
  const { envoyes } = await etatDesProblemes();
  let n = 0;
  for (const { rang, seul, carrousel: c } of aEnvoyer({ history, envoyes, now })) {
    // sans lien direct du post (relevé au passage suivant), on attend : la fenêtre laisse le temps
    if (!c.lienPost) {
      log(`   Story ${rang} « ${c.titre} » : lien du carrousel pas encore connu, au passage suivant`);
      continue;
    }
    const message = partageStory({ rang, seul, titre: c.titre, lienPost: c.lienPost, comptes: comptesDe(c) });
    if (await unSeul(cle(rang, c.guid), () => envoyer(message), { maintenant: now })) {
      log(`   Story ${rang} envoyée sur Telegram : ${c.titre}`);
      n++;
    }
  }
  return n;
}

// En fin de passage : si un message tombe avant la limite du passage, on l'attend puis on l'envoie.
// Limite : le passage de :20 peut attendre jusqu'à +30 min, celui de :00 jusqu'à +17 min (le suivant démarre à :20).
export function limiteDuPassage(debut) {
  const minute = new Date(debut).getUTCMinutes();
  return debut + (minute >= 20 && minute < 40 ? 30 : 17) * MIN;
}

export async function attendreEtPartager({ history, debut, log = console.log, attendre = (ms) => new Promise((r) => setTimeout(r, ms)), maintenant = () => Date.now(), actif = notificationActive('story-partage') }) {
  if (!actif) return;
  const limite = limiteDuPassage(debut);
  for (let tour = 0; tour < 2; tour++) {
    const { envoyes } = await etatDesProblemes();
    const prochaine = prochaineEcheance({ history, envoyes, now: maintenant() });
    if (!prochaine || prochaine > limite) return;
    log(`Partage en story : message dû à ${new Date(prochaine).toISOString().slice(11, 16)} UTC, attente de ${Math.round((prochaine - maintenant()) / 1000)} s`);
    await attendre(Math.max(0, prochaine - maintenant()) + 5000);
    await partagerStories({ history, now: maintenant(), log, actif });
  }
}
