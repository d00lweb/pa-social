// Planification pure (sans E/S) : créneaux par réseau, heures creuses, écart minimum, décalage aléatoire
const MINUTE = 60e3;
const HOUR = 60 * MINUTE;

// Un formateur par fuseau, gardé : la file en demande des milliers à chaque passage
const FORMATS = new Map();
const formateur = (genre, timeZone, options) => {
  const cle = `${genre}|${timeZone}`;
  if (!FORMATS.has(cle)) FORMATS.set(cle, new Intl.DateTimeFormat(genre === 'heure' ? 'en-GB' : 'en-CA', { timeZone, ...options }));
  return FORMATS.get(cle);
};

export function localHour(ms, timeZone) {
  const parts = formateur('heure', timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get('hour') + get('minute') / 60;
}

export function isQuiet(ms, quiet, timeZone) {
  if (!quiet) return false;
  const h = localHour(ms, timeZone);
  return quiet.start > quiet.end ? h >= quiet.start || h < quiet.end : h >= quiet.start && h < quiet.end;
}

// Premier instant hors heures creuses, par pas de 5 min (changements d'heure compris)
export function nextOpen(ms, quiet, timeZone) {
  let t = ms;
  for (let i = 0; i < 24 * 12 && isQuiet(t, quiet, timeZone); i++) t += 5 * MINUTE;
  return t;
}

// Jour civil local (aaaa-mm-jj) : sert à compter les publications de la journée
export const dayKey = (ms, timeZone) => formateur('jour', timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

// Publications déjà faites aujourd'hui sur un réseau
export const countToday = (history, channelId, now, timeZone) =>
  history.filter((e) => e.channel === channelId && dayKey(new Date(e.at).getTime(), timeZone) === dayKey(now, timeZone)).length;

// Premier créneau ouvert du lendemain : ce qui dépasse le plafond du jour attend là
export function nextDay(ms, quiet, timeZone) {
  const jour = dayKey(ms, timeZone);
  let t = ms;
  for (let i = 0; i < 48 && dayKey(t, timeZone) === jour; i++) t += HOUR;
  return nextOpen(t, quiet, timeZone);
}

const pick = ([min, max], rng) => min + rng() * (max - min);
export const jitter = (range, rng = Math.random) => pick(range, rng) * MINUTE;
// gapHours : nombre fixe ou intervalle [min, max] tiré au hasard à chaque publication
const range = (v) => (Array.isArray(v) ? v : [v, v]);
export const minGapMs = (channel) => range(channel.gapHours)[0] * HOUR;

// ── Le moteur des meilleurs horaires ──
// Chaque réseau a ses créneaux, choisis d'après les études d'audience (sources dans
// config/channels.json) : un post au plus par créneau, à un passage du robot tiré au hasard parmi
// ceux que le créneau contient. L'heure n'est jamais fixe, et elle est toujours réelle : un instant
// tiré entre deux passages ne partirait qu'au suivant, parfois hors créneau.
// Exception : une actualité chaude part au passage suivant sans attendre de créneau, comme dans une
// rédaction — la fraîcheur prime sur l'horaire. Dans tous les cas : heures creuses respectées, écart
// minimum avec le post précédent du même réseau, plafond du jour vérifié au moment de publier.

// Cadence du robot : le cron o2switch le déclenche à :00 et :20. Le cron GitHub, trop irrégulier
// (2 passages sur 48 demandés, mesuré le 18/09/2026), n'entre pas dans le calcul.
export const PASSAGES = [0, 20];
// Le robot démarre au passage mais n'atteint la publication que quelques minutes plus tard
const TOLERANCE_H = 0.25;
export const URGENT = 'actu_chaude';

const enHeures = (hhmm) => {
  const [h, m = 0] = String(hhmm).split(':').map(Number);
  return h + m / 60;
};

// Index du créneau qui contient l'instant, en heure locale, ou -1
export function creneauDe(ms, creneaux, timeZone, tolerance = 0) {
  const h = localHour(ms, timeZone);
  return creneaux.findIndex(([debut, fin]) => h >= enHeures(debut) && h <= enHeures(fin) + tolerance);
}

const cleCreneau = (ms, creneaux, timeZone, tolerance = 0) => {
  const i = creneauDe(ms, creneaux, timeZone, tolerance);
  return i < 0 ? null : `${dayKey(ms, timeZone)}#${i}`;
};

const ecartMinMs = (channel) => (channel.ecartMinHeures ?? 0) * HOUR;

// Passages du robot à partir de `ms` (inclus), sur 9 jours au plus. Les minutes sont les mêmes
// en heure de Paris et en UTC, le décalage étant d'heures entières, changements d'heure compris.
function* passagesDepuis(ms, passages) {
  const t = new Date(Math.ceil(ms / MINUTE) * MINUTE);
  for (let i = 0; i < 60 * 24 * 9; i++, t.setTime(t.getTime() + MINUTE)) {
    if (passages.includes(t.getUTCMinutes())) yield t.getTime();
  }
}

export function planCreneau({ now, lastAt = 0, lastPlannedAt = 0, channel, timeZone, nature = null, rng = Math.random, passages = PASSAGES }) {
  // Actualité chaude : premier passage hors nuit, à l'écart minimum du dernier post PUBLIÉ.
  // Elle ne se range pas derrière les posts prévus plus tard : c'est eux qui lui céderont la place.
  if (nature === URGENT) {
    const depart = Math.max(now, lastAt ? lastAt + ecartMinMs(channel) : 0);
    for (const t of passagesDepuis(depart, passages)) if (!isQuiet(t, channel.quietHours, timeZone)) return t;
    return Math.round(depart);
  }
  const dernier = Math.max(lastAt, lastPlannedAt);
  // le créneau du dernier post, publié ou prévu, est pris : on passe au suivant
  const pris = dernier ? cleCreneau(dernier, channel.creneaux, timeZone, TOLERANCE_H) : null;
  const depart = Math.max(now, dernier ? dernier + Math.max(ecartMinMs(channel), MINUTE) : 0);
  const candidats = [];
  let retenu = null;
  for (const t of passagesDepuis(depart, passages)) {
    // un créneau qui finit pile au début de la nuit : ce dernier passage n'est pas proposé
    const cle = isQuiet(t, channel.quietHours, timeZone) ? null : cleCreneau(t, channel.creneaux, timeZone);
    if (!cle || cle === pris) {
      if (candidats.length) break;
      continue;
    }
    if (retenu && cle !== retenu) break;
    retenu = cle;
    candidats.push(t);
  }
  if (!candidats.length) return Math.round(now);
  return candidats[Math.min(candidats.length - 1, Math.floor(rng() * candidats.length))];
}

// Heure prévue. Réseau à créneaux : le moteur des meilleurs horaires. Réseau sans créneaux (conservé
// pour la compatibilité) : écart variable après le dernier post, hors nuit, décalage aléatoire.
export function planDueAt({ now, lastAt = 0, lastPlannedAt = 0, channel, timeZone, nature = null, rng = Math.random }) {
  if (channel.creneaux) return planCreneau({ now, lastAt, lastPlannedAt, channel, timeZone, nature, rng });
  const base = Math.max(lastAt, lastPlannedAt);
  let due = Math.max(now, base ? base + pick(range(channel.gapHours), rng) * HOUR : 0) + jitter(channel.jitterMinutes, rng);
  if (isQuiet(due, channel.quietHours, timeZone)) {
    due = nextOpen(due, channel.quietHours, timeZone) + jitter(channel.morningJitterMinutes ?? channel.jitterMinutes, rng);
  }
  return Math.round(due);
}

// Au moment de publier : null si c'est possible, sinon la nouvelle heure prévue
export function recheck({ now, lastAt = 0, channel, timeZone, nature = null, rng = Math.random }) {
  if (channel.creneaux) {
    const tropTot = Boolean(lastAt) && now - lastAt < ecartMinMs(channel);
    const replanifier = () => planCreneau({ now, lastAt, channel, timeZone, nature, rng });
    // actualité chaude : dès que la nuit et l'écart minimum le permettent
    if (nature === URGENT) return !tropTot && !isQuiet(now, channel.quietHours, timeZone) ? null : replanifier();
    // sinon : dans un créneau encore libre aujourd'hui, à l'écart minimum du post précédent
    const ici = cleCreneau(now, channel.creneaux, timeZone, TOLERANCE_H);
    const pris = lastAt ? cleCreneau(lastAt, channel.creneaux, timeZone, TOLERANCE_H) : null;
    return ici && ici !== pris && !tropTot ? null : replanifier();
  }
  if (lastAt && now < lastAt + minGapMs(channel)) return planDueAt({ now, lastAt, channel, timeZone, rng });
  if (isQuiet(now, channel.quietHours, timeZone)) return planDueAt({ now, channel, timeZone, rng });
  return null;
}

// ── Minute exacte de départ ──
// Chaque post automatique reçoit, à l'avance, sa minute de départ dans son passage : tirée au hasard
// entre 3 et 15 min après le début du passage, à 3 min au moins de tout autre réseau du même passage.
// Jamais pile à l'heure, jamais deux réseaux ensemble — et l'heure affichée est l'heure réelle.
// Mesuré le 18/09/2026 avant l'étalement : 7 paires de réseaux parties à moins de 2 min d'intervalle
// sur 24 publications, dont Instagram, Bluesky et le kit X à la même minute.
export const FENETRE_DEPART = [3, 15];
export const ECART_DEPARTS = 3;

// pris : minutes déjà attribuées dans ce passage, en ms depuis son début.
// max : dernière minute permise, pour ne jamais dépasser la fin du créneau affiché.
// Le tirage se fait dans les intervalles réellement libres : s'il reste une place, elle est trouvée.
export function tirerMinute(pris = [], rng = Math.random, max = FENETRE_DEPART[1] * MINUTE) {
  const debut = FENETRE_DEPART[0] * MINUTE;
  const fin = Math.max(debut, Math.min(max, FENETRE_DEPART[1] * MINUTE));
  const ecart = ECART_DEPARTS * MINUTE;
  let libres = [[debut, fin]];
  for (const p of pris) {
    libres = libres.flatMap(([a, b]) => [[a, Math.min(b, p - ecart)], [Math.max(a, p + ecart), b]]).filter(([a, b]) => b >= a);
  }
  // passage saturé : juste après le plus tardif, la durée d'un passage reste bornée
  if (!libres.length) return Math.max(debut, ...pris) + ecart;
  let reste = rng() * libres.reduce((s, [a, b]) => s + (b - a), 0);
  for (const [a, b] of libres) {
    if (reste <= b - a) return Math.round(a + reste);
    reste -= b - a;
  }
  return libres.at(-1)[1];
}

// Dernière minute de départ permise dans ce passage : jamais au-delà de la fin du créneau affiché
function limiteMinute(channel, passage, nature, timeZone) {
  const max = FENETRE_DEPART[1] * MINUTE;
  if (nature === URGENT || !channel.creneaux) return max;
  const i = creneauDe(passage, channel.creneaux, timeZone);
  if (i < 0) return max;
  const reste = (enHeures(channel.creneaux[i][1]) - localHour(passage, timeZone)) * HOUR;
  return Math.max(FENETRE_DEPART[0] * MINUTE, Math.min(max, Math.round(reste)));
}

// Début du passage du robot qui contient l'instant
export function passageDe(ms, passages = PASSAGES) {
  const t = Math.floor(ms / MINUTE) * MINUTE;
  for (let i = 0; i < 60; i++) if (passages.includes(new Date(t - i * MINUTE).getUTCMinutes())) return t - i * MINUTE;
  return t;
}

// ── Rythme adapté à la file (14/12/2026) ──
// Les créneaux de renfort d'un réseau ne s'ouvrent que quand sa file se remplit : `des` = nombre de posts
// (en attente + déjà partis aujourd'hui) à partir duquel le créneau compte. Le plafond du jour suit.
export const PLAFOND_JOUR = 4;
const enMinutes = (hhmm) => Math.round(enHeures(hhmm) * 60);
// Les créneaux de base se règlent depuis le dashboard : un renfort ne compte que s'il tient avec eux
// (hors nuit, à l'écart minimum de tout autre créneau, quatre posts par jour au plus). Sinon il ne
// s'ouvre jamais. Rendus dans l'ordre d'ouverture.
export function renfortsOuvrables(channel) {
  const pris = (channel?.creneaux ?? []).map(([a, b]) => [enMinutes(a), enMinutes(b)]);
  const plafond = channel?.maxPerDay ?? pris.length;
  const ecart = Math.round((channel?.ecartMinHeures ?? 0) * 60);
  const nuit = channel?.quietHours;
  const retenus = [];
  const candidats = (channel?.creneauxRenfort ?? [])
    .filter((r) => Array.isArray(r?.creneau) && r.creneau.length === 2 && Number.isFinite(r.des))
    .sort((a, b) => a.des - b.des);
  for (const r of candidats) {
    const [d, f] = r.creneau.map(enMinutes);
    const deJour = !nuit || (d >= nuit.end * 60 && f <= nuit.start * 60);
    if (!(d < f) || !deJour || plafond + retenus.length >= PLAFOND_JOUR) continue;
    if (pris.some(([a, b]) => d - b < ecart && a - f < ecart)) continue;
    pris.push([d, f]);
    retenus.push(r);
  }
  return retenus;
}
const ouvrir = (channel, renforts) => {
  if (!renforts.length) return channel;
  const creneaux = [...channel.creneaux, ...renforts.map((r) => r.creneau)].sort((a, b) => enHeures(a[0]) - enHeures(b[0]));
  return { ...channel, creneaux, maxPerDay: (channel.maxPerDay ?? channel.creneaux.length) + renforts.length };
};
export function canalAdapte(channel, charge) {
  if (!channel?.creneaux) return channel;
  return ouvrir(channel, renfortsOuvrables(channel).filter((r) => charge >= r.des));
}
const enAttente = (q) => (q.status ?? 'pending') === 'pending';
export const chargeDe = (id, items, historique, now, timeZone) =>
  items.filter((q) => q.channel === id && enAttente(q)).length + countToday(historique, id, now, timeZone);

// Le réglage d'un réseau pour ce passage. La charge ouvre les renforts ; et si un sujet daté n'avait plus
// de place avant sa date, les renforts suivants s'ouvrent un par un : plutôt un post de plus ce jour-là
// qu'un sujet perdu. En dernier recours, le post qui allait partir lui cède sa place (cedeAuxDates).
// L'essai se fait sur des copies, au dernier passage de chaque créneau (le cas le plus défavorable) :
// si le sujet tient là, il tient au tirage réel.
const SANS_PLACE = 'sujet daté : plus de place avant sa date';
export function canalElargi({ channel, id = channel?.id, items, historique = [], now, timeZone, passages = PASSAGES, scores = {} }) {
  if (!channel?.creneaux) return channel;
  const ouvrables = renfortsOuvrables(channel);
  const charge = chargeDe(id, items, historique, now, timeZone);
  const n = ouvrables.filter((r) => charge >= r.des).length;
  const niveaux = Array.from({ length: ouvrables.length - n + 1 }, (_, k) => ouvrir(channel, ouvrables.slice(0, n + k)));
  const file = items.filter((q) => q.channel === id && enAttente(q));
  if (!file.some((q) => jourLimite(q, timeZone))) return niveaux[0];
  const perd = (canal) => {
    const essai = file.map((q) => ({ ...q }));
    ordonnerFile({ items: essai, historique, canaux: { [id]: canal }, now, timeZone, rng: () => 0.999, passages, scores });
    return essai.some((q) => q.status === 'perime' && q.raison === SANS_PLACE);
  };
  for (const cede of [false, true]) {
    for (const niveau of niveaux) {
      const canal = cede ? { ...niveau, cedeAuxDates: true } : niveau;
      if (!perd(canal)) return canal;
    }
  }
  return niveaux.at(-1); // rien n'y fait : au plus large, sans déranger le post qui part
}

// ── Sujets datés (14/12/2026) ──
// dossier.perime : dernier jour où publier a encore un intérêt (événement, marché, fermeture). Le post part
// au plus tard la veille, ou le jour de parution de l'article s'il est plus tardif ; après, il ne part plus.
const JOUR = 24 * HOUR;
const jourPlus = (jour, n) => new Date(Date.parse(`${jour}T12:00:00Z`) + n * JOUR).toISOString().slice(0, 10);
const estJour = (j) => /^\d{4}-\d{2}-\d{2}$/.test(j ?? '') && !Number.isNaN(Date.parse(`${j}T12:00:00Z`));
export function jourLimite(q, timeZone) {
  const fin = q?.dossier?.perime;
  if (q?.relance || !estJour(fin)) return null; // relancé à la main : c'est la rédaction qui décide
  const date = new Date(q.article?.date ?? NaN).getTime();
  const paru = date > 0 ? dayKey(date, timeZone) : null; // date illisible : comme sans date
  if (paru && paru > fin) return null; // article paru après la date : ce n'est pas une annonce
  const veille = jourPlus(fin, -1);
  return paru && paru > veille ? paru : veille;
}

// Nature qui compte pour l'horaire : un sujet daté qui ne tiendrait pas dans les créneaux, ou un article
// relancé à la main, part comme une actualité chaude
export const natureDe = (q) => (q?.presse ? URGENT : q?.dossier?.nature ?? null);

// ── Ordre de passage (14/12/2026) ──
// 0 l'actualité chaude et l'article relancé à la main ; 1 le sujet daté le plus proche de sa fin (7 jours) ;
// 2 le plus récent (48 h) ; 3 les anciens, d'abord ceux qui ont le mieux marché sur les réseaux où ils sont
// déjà sortis (sans mesure : dans la moyenne). Rien ne sort jamais de la file pour son âge : les anciens
// comblent les jours creux. Un sujet daté « pressé » garde son rang : passé devant, il repousserait
// derrière lui tout ce qui était prévu avant.
const FRAIS = 48 * HOUR;
const DATE_PROCHE = 7;
const prioritaire = (q) => q?.dossier?.nature === URGENT || Boolean(q?.relance);
export function ordreDePassage({ now, timeZone, scores = {} }) {
  const proche = jourPlus(dayKey(now, timeZone), DATE_PROCHE);
  const fiche = (q) => {
    const limite = jourLimite(q, timeZone);
    const date = q.article?.date ?? 0;
    const classe = prioritaire(q) ? 0 : limite && limite <= proche ? 1 : date && now - date <= FRAIS ? 2 : 3;
    return { classe, limite, date, score: scores[q.guid] ?? 1 };
  };
  return (qa, qb) => {
    const [a, b] = [fiche(qa), fiche(qb)];
    if (a.classe !== b.classe) return a.classe - b.classe;
    if (a.classe === 1 && a.limite !== b.limite) return a.limite < b.limite ? -1 : 1;
    if (a.classe === 3 && a.score !== b.score) return b.score - a.score;
    if (a.classe >= 1 && a.date !== b.date) return b.date - a.date;
    return qa.dueAt - qb.dueAt;
  };
}

// ── La file, toujours vraie ──
// À chaque passage, le robot revalide TOUTE la file selon les règles en vigueur, pas seulement les posts
// arrivés à échéance. Une heure devenue fausse (règles changées, créneau terminé ou occupé, plafond du
// jour atteint, post trop proche du précédent) est recalculée aussitôt, raison notée ; une heure juste
// ne bouge plus. Chaque post reçoit en même temps sa minute exacte. La file dit donc toujours la vérité,
// et la page de pilotage l'affiche telle quelle, sans rien deviner. Avant, l'heure n'était recalculée
// qu'à l'échéance et la page devait la deviner : d'où les « reporté » et « en retard » affichés à tort.
const MARGE_SANS_MINUTE = 20 * MINUTE; // tant que la minute n'est pas tirée, on compte large
const AVANCE = 'un créneau plus tôt était libre';
const DOUBLE = 'un autre post passe avant dans ce créneau';
const FERME = 'le créneau de renfort s’est refermé';
const PROCHE = 'trop proche du post précédent';
const PRESSE = 'sujet daté : avancé pour sortir avant sa fin';
// la vie de la file : la place change sans que rien n'ait raté, pas d'« heure recalculée » à montrer
const VIE_DE_LA_FILE = new Set([AVANCE, DOUBLE, FERME, PROCHE]);

function motifInvalide({ q, passage, nature, channel, courant, dernier, parJour, creneauxPris, timeZone }) {
  if (passage < courant) return 'son créneau était passé';
  if (isQuiet(q.dueAt, channel.quietHours, timeZone)) return 'l’heure tombait dans les heures creuses';
  if (nature !== URGENT) {
    const cle = cleCreneau(passage, channel.creneaux, timeZone);
    if (!cle) return (channel.creneauxRenfort ?? []).some((r) => Array.isArray(r?.creneau) && creneauDe(passage, [r.creneau], timeZone) >= 0) ? FERME : 'l’heure n’était pas dans les créneaux du réseau';
    if (creneauxPris.has(cle)) return DOUBLE;
  }
  if ((parJour.get(dayKey(q.dueAt, timeZone)) ?? 0) >= channel.maxPerDay) return 'le nombre de posts du jour était atteint';
  if (dernier && q.dueAt - dernier < ecartMinMs(channel)) return PROCHE;
  return null;
}

// items : posts en attente, modifiés sur place (dueAt, et au besoin prevuInitialement et raison).
// canaux : { id: configuration } des réseaux actifs et non en pause. Rend la liste des recalculs.
// scores : { guid: résultat de l'article sur les réseaux où il est déjà sorti } (ordre des anciens)
export function ordonnerFile({ items, historique = [], canaux, now, timeZone, rng = Math.random, passages = PASSAGES, scores = {} }) {
  const courant = passageDe(now, passages);
  const minutesPrises = new Map();
  const prendre = (ms) => {
    const p = passageDe(ms, passages);
    minutesPrises.set(p, [...(minutesPrises.get(p) ?? []), ms - p]);
  };
  const aTirer = [];
  const changements = [];
  const abandonner = (q, id, raison) => {
    q.status = 'perime';
    q.raison = raison;
    changements.push({ q, channel: id, titre: q.article?.title ?? '', avant: q.dueAt, raison });
  };

  for (const [id, channel] of Object.entries(canaux)) {
    if (!channel.creneaux) continue;
    // sujet daté dont la date est passée : il ne part plus (mieux vaut ne pas publier que publier trop tard)
    const aujourdhui = dayKey(now, timeZone);
    for (const q of items.filter((x) => x.channel === id && enAttente(x))) {
      const limite = jourLimite(q, timeZone);
      if (limite && aujourdhui > limite) abandonner(q, id, 'sujet daté : sa date est passée');
    }
    const file = items.filter((q) => q.channel === id && enAttente(q)).sort(ordreDePassage({ now, timeZone, scores }));
    if (!file.length) continue;
    const proche = jourPlus(aujourdhui, DATE_PROCHE);
    const parJour = new Map();
    const creneauxPris = new Set();
    const occuper = (ms) => {
      const jour = dayKey(ms, timeZone);
      parJour.set(jour, (parJour.get(jour) ?? 0) + 1);
      const cle = cleCreneau(ms, channel.creneaux, timeZone, TOLERANCE_H);
      if (cle) creneauxPris.add(cle);
    };
    const publies = historique.filter((e) => e.channel === id && e.at).map((e) => Date.parse(e.at)).sort((a, b) => a - b);
    publies.forEach(occuper);
    let dernier = publies.at(-1) ?? 0;
    // le même, compté large derrière un post de la file, que sa minute soit tirée ou non : le test
    // « un créneau plus tôt était libre » répond ainsi pareil d'un appel au suivant
    let large = dernier;

    // prochaine heure valable après le post précédent, plafond du jour compris
    const suivante = (nature, tirage = rng, depuis = dernier) => {
      let p = planDueAt({ now, lastAt: depuis, channel, timeZone, nature, rng: tirage });
      for (let k = 0; k < 8 && (parJour.get(dayKey(p, timeZone)) ?? 0) >= channel.maxPerDay; k++) {
        p = planDueAt({ now: nextDay(p, channel.quietHours, timeZone), lastAt: depuis, channel, timeZone, nature, rng: tirage });
      }
      return p;
    };

    let verrou = false;
    for (let i = 0; i < file.length; i++) {
      // Le post en règle qui part au passage en cours ne cède sa place qu'à l'actualité chaude et à la
      // relance : l'ordre change avec l'heure (un article passe les 48 h, minuit), et un post doublé à
      // l'instant de partir laisserait son créneau vide. Seule exception (cedeAuxDates, décidée par
      // canalElargi) : le sujet daté dont c'est le dernier jour et qui serait perdu sinon.
      const dernierJour = (x) => Boolean(channel.cedeAuxDates) && jourLimite(x, timeZone) === aujourdhui && dayKey(x.dueAt, timeZone) > aujourdhui;
      if (!verrou && !prioritaire(file[i]) && !dernierJour(file[i])) {
        verrou = true;
        const k = file.findIndex((x, j) => j > i && passageDe(x.dueAt, passages) === courant
          && !motifInvalide({ q: x, passage: courant, nature: natureDe(x), channel, courant, dernier, parJour, creneauxPris, timeZone }));
        if (k > i) file.splice(i, 0, ...file.splice(k, 1));
      }
      const q = file[i];
      const limite = jourLimite(q, timeZone);
      if (q.presse && !q.relance && !(limite && limite <= proche)) delete q.presse; // plus de date proche : retour aux créneaux
      let nature = natureDe(q);
      const passage = passageDe(q.dueAt, passages);
      let motif = motifInvalide({ q, passage, nature, channel, courant, dernier, parJour, creneauxPris, timeZone });
      // dans l'ordre de passage, chaque post prend le premier créneau libre : un créneau qui se libère ou
      // s'ouvre (renfort) est repris, un article qui passe devant décale les suivants. Jamais vers plus
      // tard : le passage en cours n'est plus proposé, et un post qui part maintenant garde sa place.
      if (!motif && nature !== URGENT && !channel.manual) {
        const plusTot = suivante(nature, () => 0, large);
        if (plusTot < passage && cleCreneau(plusTot, channel.creneaux, timeZone) !== cleCreneau(passage, channel.creneaux, timeZone)) motif = AVANCE;
      }
      let p = motif ? suivante(nature) : null;
      // sujet daté proche de sa fin : jamais après sa limite. S'il n'y tient pas dans les créneaux, il part
      // au plus vite, à son rang ; s'il n'y a plus de place avant sa date, il ne part pas (mieux vaut ne
      // pas publier). Plus loin que 7 jours, rien à faire : il passera en tête à temps.
      if (limite && limite <= proche && dayKey(p ?? q.dueAt, timeZone) > limite) {
        // au plus vite : l'heure qu'un post déjà pressé vient de recevoir, sinon le premier passage possible
        const auPlusVite = nature === URGENT && p ? p : suivante(URGENT);
        if (dayKey(auPlusVite, timeZone) > limite) {
          abandonner(q, id, SANS_PLACE);
          continue;
        }
        q.presse = true;
        nature = URGENT;
        motif = PRESSE;
        p = auPlusVite;
      }
      if (!motif) {
        occuper(passage);
        const minute = q.dueAt - passage;
        if (channel.manual) {
          // le kit X part au passage : rien à attendre, c'est l'équipe qui publie
          q.dueAt = passage;
          dernier = passage;
          large = passage;
        } else if (minute < FENETRE_DEPART[0] * MINUTE || minute > limiteMinute(channel, passage, nature, timeZone)) {
          // pas encore de minute exacte, ou une minute venue d'ailleurs (ancienne file, nouvel essai) qui
          // sortirait du créneau affiché ou ferait attendre le robot trop longtemps : on la tire
          aTirer.push({ q, passage, max: limiteMinute(channel, passage, nature, timeZone) });
          dernier = passage + MARGE_SANS_MINUTE;
          large = dernier;
        } else {
          prendre(q.dueAt);
          dernier = q.dueAt;
          large = passage + MARGE_SANS_MINUTE;
        }
        continue;
      }
      // un post planifié à ce passage même n'a pas d'« heure initiale » à montrer ; un post qui change de
      // place parce que la file avance ou qu'un article passe devant non plus : c'est la vie de la file
      if (!q.nouveau && !VIE_DE_LA_FILE.has(motif)) {
        q.prevuInitialement ??= q.dueAt;
        q.raison = motif;
      }
      changements.push({ q, channel: id, titre: q.article?.title ?? '', avant: q.dueAt, raison: motif });
      q.dueAt = p;
      occuper(p);
      const nouveauPassage = passageDe(p, passages);
      if (!channel.manual) aTirer.push({ q, passage: nouveauPassage, max: limiteMinute(channel, nouveauPassage, nature, timeZone) });
      dernier = channel.manual ? p : nouveauPassage + MARGE_SANS_MINUTE;
      large = dernier;
    }
  }

  // minutes exactes, tirées une fois pour toutes, jamais à moins de 3 min d'un autre réseau ; dans un
  // même passage, le réseau dont le créneau se termine le plus tôt tire en premier, pour garder sa place
  for (const { q, passage, max } of aTirer.sort((a, b) => a.passage - b.passage || a.max - b.max)) {
    q.dueAt = passage + tirerMinute(minutesPrises.get(passage) ?? [], rng, max);
    prendre(q.dueAt);
  }
  for (const q of items) delete q.nouveau;
  return changements.map(({ q, ...c }) => ({ ...c, apres: q.dueAt, ...(q.status === 'perime' ? { abandonne: true } : {}) }));
}
