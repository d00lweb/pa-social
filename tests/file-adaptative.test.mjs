import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordonnerFile, canalAdapte, canalElargi, renfortsOuvrables, chargeDe, jourLimite, natureDe, ordreDePassage, planDueAt, passageDe, creneauDe, dayKey, isQuiet, recheck, countToday, PASSAGES, FENETRE_DEPART } from '../src/core/scheduler.mjs';
import { scoresAilleurs } from '../src/core/priorite.mjs';
import { jourPerime } from '../src/brain/dossier.mjs';
import { config } from '../src/core/config.mjs';
import { RESEAUX } from './fixtures/reseaux.mjs';

// File qui s'adapte (14/12/2026). Le site publie de 1 à 4 articles par jour ; à 2 posts par jour, la file
// d'Instagram avait pris 10 jours de retard et un marché de Noël était sorti le jour de sa fermeture.
// Trois règles : le rythme suit la file, l'article le plus récent passe d'abord, un sujet daté sort
// avant sa fin ou ne sort pas.

const TZ = 'Europe/Paris';
// réglages figés : changer un créneau depuis le dashboard ne doit faire échouer aucun test du moteur
const canaux = RESEAUX;
const at = (s) => Date.parse(s);
const MIN = 60e3;
const HEURE = 3600e3;
const JOUR = 24 * HEURE;
const min = (s) => { const [a, b] = s.split(':').map(Number); return a * 60 + b; }; // en minutes : pas d'arrondi
const paris = (ms) => new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const zero = () => 0;
let n = 0;
const post = (channel, dueAt, { paru = null, perime, nature = 'actu', ...extra } = {}) => ({
  guid: `g${++n}`, channel, dueAt: typeof dueAt === 'number' ? dueAt : at(dueAt), status: 'pending',
  article: { title: `article ${n}`, ...(paru ? { date: at(paru) } : {}) }, dossier: { nature, ...(perime ? { perime } : {}) }, ...extra,
});
// En décembre, Paris est à UTC+1
const ig = canaux.instagram;

// ── Le rythme suit la file ──

test('file courte : les créneaux de base, rien d’autre', () => {
  assert.equal(canalAdapte(ig, 4), ig, 'le même réglage, sans copie');
  assert.equal(canalAdapte({ creneaux: [['12:00', '13:30']] }, 50).creneaux.length, 1, 'réseau sans renfort : inchangé');
});

test('la file se remplit : un créneau de plus à 5 posts, un autre à 13, jamais davantage', () => {
  const trois = canalAdapte(ig, 5);
  assert.equal(trois.creneaux.length, 3);
  assert.equal(trois.maxPerDay, 3, 'le plafond du jour suit');
  assert.deepEqual(trois.creneaux.map((c) => c[0]), [...trois.creneaux.map((c) => c[0])].sort(), 'dans l’ordre de la journée');
  assert.equal(canalAdapte(ig, 12).creneaux.length, 3);
  assert.equal(canalAdapte(ig, 13).creneaux.length, 4);
  assert.equal(canalAdapte(ig, 300).maxPerDay, 4, 'quatre par jour au plus');
  assert.equal(ig.creneaux.length, 2, 'le réglage de base n’est pas modifié');
});

test('la charge compte ce qui attend et ce qui est parti aujourd’hui : le rythme ne retombe pas en cours de journée', () => {
  const now = at('2026-12-14T10:00:00Z');
  const items = [post('instagram', now), post('instagram', now), post('facebook', now), { ...post('instagram', now), status: 'failed' }];
  const historique = [{ channel: 'instagram', at: '2026-12-14T08:00:00Z' }, { channel: 'instagram', at: '2026-12-13T08:00:00Z' }];
  assert.equal(chargeDe('instagram', items, historique, now, TZ), 3);
});

test('créneaux de renfort : hors nuit, à l’écart minimum de leurs voisins, un passage du robot au moins, seuils croissants', () => {
  // la référence, puis le vrai réglage : celui-ci peut changer depuis le dashboard, il doit rester en règle
  for (const [nom, c, reference] of [...Object.entries(canaux).map((e) => [...e, true]), ...Object.entries(config.channels).map(([k, v]) => [`${k} (réglage en cours)`, v, false])]) {
    const renforts = c.creneauxRenfort ?? [];
    if (!renforts.length) continue;
    const tous = canalAdapte(c, Infinity).creneaux;
    if (reference) assert.equal(tous.length, c.creneaux.length + renforts.length, `${nom} : tous ouverts quand la file déborde`);
    assert.equal(canalAdapte(c, Infinity).maxPerDay, c.maxPerDay + tous.length - c.creneaux.length, `${nom} : le plafond suit les créneaux ouverts`);
    for (const [debut, fin] of tous) {
      assert.ok(min(debut) < min(fin), `${nom} : ${debut} avant ${fin}`);
      assert.ok(min(debut) >= c.quietHours.end * 60 && min(fin) <= c.quietHours.start * 60, `${nom} : ${debut} – ${fin} hors heures creuses`);
      const passages = PASSAGES.flatMap((m) => Array.from({ length: 24 }, (_, k) => k * 60 + m)).filter((x) => x >= min(debut) && x <= min(fin));
      assert.ok(passages.length >= 1, `${nom} : ${debut} – ${fin} contient un passage du robot`);
    }
    for (let i = 1; i < tous.length; i++) {
      assert.ok(min(tous[i][0]) - min(tous[i - 1][1]) >= c.ecartMinHeures * 60, `${nom} : ${tous[i - 1][1]} → ${tous[i][0]}`);
    }
    renforts.forEach((r, i) => {
      assert.ok(Number.isInteger(r.des) && r.des >= 2, `${nom} : seuil entier`);
      if (i) assert.ok(r.des > renforts[i - 1].des, `${nom} : seuils croissants`);
    });
    assert.ok(canalAdapte(c, Infinity).maxPerDay <= Math.max(4, c.maxPerDay), `${nom} : quatre posts par jour au plus`);
  }
});

// ── Sujets datés ──

test('sujet daté : il part au plus tard la veille de sa fin', () => {
  const q = post('instagram', 0, { paru: '2026-12-08T09:00:00Z', perime: '2026-12-13' });
  assert.equal(jourLimite(q, TZ), '2026-12-12');
});

test('sujet daté : paru la veille au soir ou le jour même, il garde le jour de parution', () => {
  assert.equal(jourLimite(post('instagram', 0, { paru: '2026-12-13T07:30:00Z', perime: '2026-12-13' }), TZ), '2026-12-13');
  assert.equal(jourLimite(post('instagram', 0, { paru: '2026-12-12T23:30:00Z', perime: '2026-12-13' }), TZ), '2026-12-13', '0 h 30 à Paris : déjà le 13');
});

test('pas de limite : sans date, date illisible, article paru après la date, article relancé à la main', () => {
  assert.equal(jourLimite(post('instagram', 0, { paru: '2026-12-08T09:00:00Z' }), TZ), null);
  for (const perime of ['', 'dimanche', '2026-13-45', '13/12/2026']) assert.equal(jourLimite({ article: { date: at('2026-12-08T09:00:00Z') }, dossier: { perime } }, TZ), null, perime);
  assert.equal(jourLimite(post('instagram', 0, { paru: '2026-12-14T09:00:00Z', perime: '2026-12-13' }), TZ), null, 'un compte rendu n’est pas une annonce');
  assert.equal(jourLimite(post('instagram', 0, { paru: '2026-12-08T09:00:00Z', perime: '2026-12-13', relance: true }), TZ), null);
});

test('la date lue par le rédacteur n’est gardée que si elle est sûre', () => {
  const article = { date: at('2026-12-10T09:00:00Z') };
  assert.equal(jourPerime('2026-12-13', article, 'actu'), '2026-12-13');
  assert.equal(jourPerime(' 2026-12-10 ', article, 'actu_chaude'), '2026-12-10', 'le jour même');
  assert.equal(jourPerime('2026-12-13', article, 'evergreen'), '', 'un sujet durable n’a pas de fin');
  assert.equal(jourPerime('2026-12-09', article, 'actu'), '', 'déjà passée à la parution');
  assert.equal(jourPerime('2028-01-01', article, 'actu'), '', 'à plus d’un an');
  for (const v of ['', null, undefined, 'dimanche', '2026-02-30', '2026-12-13T10:00', 20261213]) assert.equal(jourPerime(v, article, 'actu'), '', String(v));
});

// ── Ordre de passage ──

test('ordre : actualité chaude, sujet daté proche de sa fin, le plus récent, puis les anciens selon leur résultat', () => {
  const now = at('2026-12-14T10:00:00Z');
  const ancienFort = post('instagram', 1, { paru: '2026-12-06T08:00:00Z' });
  const ancienFaible = post('instagram', 2, { paru: '2026-12-09T08:00:00Z' });
  const ancienSansMesure = post('instagram', 3, { paru: '2026-12-07T08:00:00Z' });
  const recent = post('instagram', 4, { paru: '2026-12-13T12:30:00Z' });
  const toutRecent = post('instagram', 5, { paru: '2026-12-14T06:30:00Z' });
  const dateLoin = post('instagram', 6, { paru: '2026-12-05T08:00:00Z', perime: '2027-01-10' });
  const dateProche = post('instagram', 7, { paru: '2026-12-05T08:00:00Z', perime: '2026-12-19' });
  const datePlusProche = post('instagram', 8, { paru: '2026-12-04T08:00:00Z', perime: '2026-12-16' });
  const chaude = post('instagram', 9, { paru: '2026-12-10T08:00:00Z', nature: 'actu_chaude' });
  const relance = post('instagram', 10, { paru: '2026-11-01T08:00:00Z', presse: true, relance: true });
  // pressé : il part hors créneau, mais reste à son rang de sujet daté (sinon il repousse tout ce qui précède)
  const datePresse = post('instagram', 11, { paru: '2026-12-05T08:00:00Z', perime: '2026-12-18', presse: true });
  const scores = { [ancienFort.guid]: 3.2, [ancienFaible.guid]: 0.4 };
  const tous = [ancienFaible, dateLoin, recent, ancienSansMesure, chaude, dateProche, toutRecent, ancienFort, relance, datePresse, datePlusProche];
  const ordre = [...tous].sort(ordreDePassage({ now, timeZone: TZ, scores })).map((q) => q.guid);
  assert.deepEqual(ordre, [chaude, relance, datePlusProche, datePresse, dateProche, toutRecent, recent, ancienFort, ancienSansMesure, dateLoin, ancienFaible].map((q) => q.guid));
  assert.equal(natureDe(relance), 'actu_chaude');
  assert.equal(natureDe(datePresse), 'actu_chaude', 'son horaire, lui, est celui d’une actualité chaude');
  assert.equal(natureDe(recent), 'actu');
});

test('résultat ailleurs : la mesure à un jour rapportée à la médiane du réseau, le meilleur rapport gardé', () => {
  const m = (guid, channel, valeur, { jalon = 1, format } = {}) => ({ guid, channel, jalon, publieLe: '2026-12-10T08:00:00Z', ...(format ? { format } : {}), ...(channel === 'instagram' ? { portee: valeur } : { vues: valeur }) });
  const fond = (channel, valeur, extra) => Array.from({ length: 4 }, (_, i) => m(`${channel}-${extra?.format ?? ''}-${i}`, channel, valeur, extra));
  const scores = scoresAilleurs([
    ...fond('facebook', 2000, { format: 'photo' }), ...fond('facebook', 200, { format: 'lien' }), ...fond('threads', 100),
    m('a', 'facebook', 2000, { format: 'photo' }), m('b', 'facebook', 6000, { format: 'photo' }), m('c', 'facebook', 600, { format: 'lien' }),
    m('a', 'threads', 400), m('b', 'threads', 100),
    m('d', 'facebook', 99999, { jalon: 7, format: 'photo' }), m('e', 'bluesky', 50), m('f', 'instagram', 900),
  ]);
  assert.equal(scores.b, 3, 'Facebook en photo : 6 000 pour une médiane de 2 000');
  assert.equal(scores.a, 4, 'Threads : 400 pour une médiane de 100, mieux que son résultat sur Facebook');
  assert.equal(scores.c, 3, 'un lien se compare aux liens : 600 pour 200');
  assert.equal(scores.d, undefined, 'seule la mesure à un jour compte');
  assert.equal(scores.e, undefined, 'réseau sans mesure de vues');
  assert.equal(scores.f, undefined, 'trop peu de mesures pour une médiane');
  assert.deepEqual(scoresAilleurs([]), {});
  assert.deepEqual(scoresAilleurs(undefined), {});
  assert.deepEqual(scoresAilleurs({ pas: 'une liste' }), {});
});

// ── La file, dans l'ordre ──

test('un article qui vient de paraître passe devant : les anciens glissent d’un créneau, sans « heure recalculée »', () => {
  const now = at('2026-12-14T09:05:00Z'); // 10 h 05
  const a = post('instagram', '2026-12-14T11:03:00Z', { paru: '2026-12-08T08:00:00Z' }); // 12:03
  const b = post('instagram', '2026-12-14T17:03:00Z', { paru: '2026-12-09T08:00:00Z' }); // 18:03
  const neuf = post('instagram', '2026-12-15T11:00:00Z', { paru: '2026-12-14T08:50:00Z', nouveau: true });
  // l'ancien le plus récent d'abord, à résultat égal
  const changements = ordonnerFile({ items: [a, b, neuf], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(neuf.dueAt, TZ)} ${paris(neuf.dueAt)}`, '2026-12-14 12:03', 'le nouveau prend le premier créneau');
  assert.equal(`${dayKey(b.dueAt, TZ)} ${paris(b.dueAt)}`, '2026-12-14 18:03');
  assert.equal(`${dayKey(a.dueAt, TZ)} ${paris(a.dueAt)}`, '2026-12-15 12:03');
  assert.equal(a.prevuInitialement, undefined, 'la vie de la file ne s’affiche pas comme un recalcul');
  assert.equal(a.raison, undefined);
  assert.ok(changements.some((c) => /passe avant/.test(c.raison)), 'mais le journal le dit');
  assert.equal(ordonnerFile({ items: [a, b, neuf], canaux: { instagram: ig }, now: now + 20 * MIN, timeZone: TZ }).length, 0, 'stable au passage suivant');
});

test('un créneau libre plus tôt est repris : la file ne laisse pas de trou', () => {
  const now = at('2026-12-14T09:05:00Z');
  const a = post('instagram', '2026-12-15T17:03:00Z', { paru: '2026-12-08T08:00:00Z' });
  const changements = ordonnerFile({ items: [a], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(a.dueAt, TZ)} ${paris(a.dueAt)}`, '2026-12-14 12:03');
  assert.match(changements[0].raison, /plus tôt/);
  assert.equal(a.raison, undefined);
});

test('file pleine : les créneaux de renfort servent, quatre posts par jour', () => {
  const now = at('2026-12-14T05:05:00Z'); // 6 h 05
  const items = Array.from({ length: 14 }, (_, i) => post('instagram', now + (i + 1) * 12 * HEURE, { paru: '2026-12-01T08:00:00Z' }));
  const canal = canalAdapte(ig, chargeDe('instagram', items, [], now, TZ));
  ordonnerFile({ items, canaux: { instagram: canal }, now, timeZone: TZ, rng: zero });
  const parJour = {};
  for (const q of items) (parJour[dayKey(q.dueAt, TZ)] ??= []).push(paris(q.dueAt));
  assert.deepEqual(Object.values(parJour).map((l) => l.length), [4, 4, 4, 2]);
  assert.deepEqual(parJour['2026-12-14'].sort(), ['07:23', '12:03', '18:03', '22:03']);
});

test('sujet daté : il passe avant les autres dès que sa fin approche', () => {
  const now = at('2026-12-14T09:05:00Z');
  const anciens = Array.from({ length: 6 }, (_, i) => post('instagram', now + (i + 1) * 12 * HEURE, { paru: '2026-12-13T08:00:00Z' }));
  const marche = post('instagram', now + 9 * JOUR, { paru: '2026-12-10T08:00:00Z', perime: '2026-12-20' });
  ordonnerFile({ items: [...anciens, marche], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(marche.dueAt, TZ)} ${paris(marche.dueAt)}`, '2026-12-14 12:03', 'premier créneau libre');
  assert.equal(marche.presse, undefined, 'il tient dans les créneaux : pas de départ pressé');
});

test('sujet daté qui ne tient plus dans les créneaux : il part au passage suivant, comme une actualité chaude', () => {
  const now = at('2026-12-12T19:05:00Z'); // samedi 20 h 05, les deux créneaux du jour sont passés
  const marche = post('instagram', '2026-12-13T11:03:00Z', { paru: '2026-12-12T18:50:00Z', perime: '2026-12-13' }); // limite : le 12
  const changements = ordonnerFile({ items: [marche], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(marche.dueAt, TZ)} ${paris(marche.dueAt)}`, '2026-12-12 20:23');
  assert.equal(marche.presse, true);
  assert.match(changements[0].raison, /avant sa fin/);
  assert.equal(ordonnerFile({ items: [marche], canaux: { instagram: ig }, now: now + 10 * MIN, timeZone: TZ }).length, 0, 'il garde son heure');
});

test('sujet daté dont la date est passée : il ne part plus, et la raison reste', () => {
  const now = at('2026-12-13T09:05:00Z'); // dimanche, dernier jour du marché
  const marche = post('instagram', '2026-12-13T11:03:00Z', { paru: '2026-12-08T08:00:00Z', perime: '2026-12-13' }); // limite : le 12
  const autre = post('instagram', '2026-12-13T17:03:00Z', { paru: '2026-12-08T09:00:00Z' });
  const changements = ordonnerFile({ items: [marche, autre], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(marche.status, 'perime');
  assert.match(marche.raison, /date est passée/);
  assert.equal(changements.find((c) => c.abandonne)?.titre, marche.article.title);
  assert.equal(`${dayKey(autre.dueAt, TZ)} ${paris(autre.dueAt)}`, '2026-12-13 12:03', 'sa place est reprise');
});

test('un article relancé à la main part au passage, même daté et dépassé', () => {
  const now = at('2026-12-13T09:05:00Z');
  const q = post('instagram', now, { paru: '2026-12-08T08:00:00Z', perime: '2026-12-13', presse: true, relance: true, nouveau: true });
  ordonnerFile({ items: [q], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(q.status, 'pending');
  assert.equal(paris(q.dueAt), '10:05', 'au passage en cours');
});

test('une actualité chaude garde sa place en tête et son heure', () => {
  const now = at('2026-12-14T13:05:00Z'); // 14 h 05
  const chaude = post('instagram', '2026-12-14T13:20:00Z', { paru: '2026-12-14T12:50:00Z', nature: 'actu_chaude' });
  const autre = post('instagram', '2026-12-14T17:03:00Z', { paru: '2026-12-14T08:00:00Z' });
  ordonnerFile({ items: [autre, chaude], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.equal(paris(chaude.dueAt), '14:23');
  assert.equal(paris(autre.dueAt), '18:03');
});

// Générateur reproductible
const graine = (s) => () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
const jourPlus = (jour, k) => new Date(Date.parse(`${jour}T12:00:00Z`) + k * JOUR).toISOString().slice(0, 10);
// premier passage du robot hors nuit, à partir d'un instant (le passage en cours n'en est pas un)
const premierPassage = (ms, canal) => {
  let t = Math.ceil(ms / MIN) * MIN;
  while (!PASSAGES.includes(new Date(t).getUTCMinutes()) || isQuiet(t, canal.quietHours, TZ)) t += MIN;
  return t;
};

test('quelle que soit la file, elle ressort en règle, dans l’ordre, et ne bouge plus au passage suivant', () => {
  const ids = ['instagram', 'facebook', 'bluesky', 'threads'];
  for (let tour = 1; tour <= 200; tour++) {
    const rng = graine(tour);
    const now = at('2026-12-14T04:07:00Z') + Math.floor(rng() * 24) * HEURE;
    const items = Array.from({ length: 2 + Math.floor(rng() * 40) }, () => {
      const paru = now - rng() * 12 * JOUR;
      const perime = rng() < 0.25 ? new Date(now + (rng() * 12 - 2) * JOUR).toISOString().slice(0, 10) : undefined;
      return {
        guid: `t${tour}-${++n}`, channel: ids[Math.floor(rng() * ids.length)], dueAt: Math.round(now - 6 * HEURE + rng() * 200 * HEURE), status: 'pending',
        article: { title: `a${n}`, date: paru }, dossier: { nature: rng() < 0.1 ? 'actu_chaude' : 'actu', ...(perime ? { perime } : {}) },
      };
    });
    const historique = Array.from({ length: Math.floor(rng() * 3) }, () => ({ channel: ids[Math.floor(rng() * ids.length)], at: new Date(now - rng() * 5 * HEURE).toISOString() }));
    const scores = Object.fromEntries(items.filter(() => rng() < 0.5).map((q) => [q.guid, Math.round(rng() * 300) / 100]));
    const adaptes = Object.fromEntries(ids.map((id) => [id, canalElargi({ channel: canaux[id], id, items, historique, now, timeZone: TZ, scores })]));
    const depart = new Map(items.map((q) => [q, structuredClone(q)]));
    ordonnerFile({ items, historique, canaux: adaptes, now, timeZone: TZ, rng, scores });
    const courant = passageDe(now);
    const aujourdhui = dayKey(now, TZ);

    for (const id of ids) {
      const c = adaptes[id];
      const publies = historique.filter((e) => e.channel === id).map((e) => Date.parse(e.at));
      const file = items.filter((q) => q.channel === id && q.status === 'pending').sort((a, b) => a.dueAt - b.dueAt);
      const creneaux = new Set(publies.map((p) => `${dayKey(p, TZ)}#${creneauDe(p, c.creneaux, TZ, 0.25)}`));
      const parJour = new Map();
      for (const p of publies) parJour.set(dayKey(p, TZ), (parJour.get(dayKey(p, TZ)) ?? 0) + 1);
      file.forEach((q, i) => {
        const quand = `tour ${tour}, ${id}, ${new Date(q.dueAt).toISOString()}`;
        const p = passageDe(q.dueAt);
        assert.ok(p >= courant, `jamais dans le passé (${quand})`);
        if (natureDe(q) !== 'actu_chaude') {
          const k = creneauDe(p, c.creneaux, TZ);
          assert.ok(k >= 0, `toujours dans un créneau (${quand})`);
          const cle = `${dayKey(p, TZ)}#${k}`;
          assert.ok(!creneaux.has(cle), `un seul post par créneau (${quand})`);
          creneaux.add(cle);
        }
        parJour.set(dayKey(q.dueAt, TZ), (parJour.get(dayKey(q.dueAt, TZ)) ?? 0) + 1);
        const precedent = i ? file[i - 1].dueAt : Math.max(0, ...publies);
        if (precedent) assert.ok(q.dueAt - precedent >= c.ecartMinHeures * HEURE, `écart minimum (${quand})`);
        const minute = q.dueAt - p;
        assert.ok(minute >= FENETRE_DEPART[0] * MIN && minute <= 20 * MIN, `minute tirée dans son passage (${quand})`);
      });
      for (const [jour, total] of parJour) assert.ok(total <= c.maxPerDay || jour < aujourdhui, `plafond du jour (tour ${tour}, ${id}, ${jour} : ${total}/${c.maxPerDay})`);
      // un sujet daté proche de sa fin (7 jours) n'est jamais prévu après sa limite, pressé ou non
      for (const q of file) {
        const limite = jourLimite(q, TZ);
        if (!limite) continue;
        assert.ok(aujourdhui <= limite, `aucun sujet dépassé ne reste en file (tour ${tour}, ${id})`);
        if (limite <= jourPlus(aujourdhui, 7)) assert.ok(dayKey(q.dueAt, TZ) <= limite, `jamais prévu après sa limite (tour ${tour}, ${id}, ${limite})`);
      }
      // tous les posts se suivent dans l'ordre de passage, calculé sur la file telle qu'elle était
      // (le post en règle qui part au passage en cours passe juste après l'actualité chaude et la relance)
      const ordre = ordreDePassage({ now, timeZone: TZ, scores });
      const devantTous = (q) => q.dossier.nature === 'actu_chaude' || Boolean(q.relance);
      // seule exception (réglage « cedeAuxDates ») : le sujet daté dont c'est le dernier jour, pas encore placé
      const cede = (q) => devantTous(q) || (Boolean(c.cedeAuxDates) && jourLimite(q, TZ) === aujourdhui && dayKey(depart.get(q).dueAt, TZ) > aujourdhui);
      const rangAvec = (extra = []) => {
        const liste = [...file, ...extra].sort((a, b) => ordre(depart.get(a), depart.get(b)));
        const i = liste.findIndex((q) => !cede(q));
        const enCours = i < 0 ? null : liste.find((q, j) => j > i && q.status === 'pending' && passageDe(q.dueAt) === courant && !devantTous(q));
        if (enCours) liste.splice(i, 0, ...liste.splice(liste.indexOf(enCours), 1));
        return liste;
      };
      const rang = rangAvec();
      for (let i = 1; i < rang.length; i++) assert.ok(rang[i - 1].dueAt < rang[i].dueAt, `ordre de passage respecté (tour ${tour}, ${id}, rang ${i})`);
      // un abandon se justifie : date passée, ou plus aucun départ possible avant la fin de sa limite
      for (const q of items.filter((x) => x.channel === id && x.status === 'perime')) {
        const limite = jourLimite(q, TZ);
        if (aujourdhui > limite) continue;
        assert.match(q.raison, /plus de place/, `tour ${tour}`);
        const avecLui = rangAvec([q]);
        const devant = avecLui.slice(0, avecLui.indexOf(q));
        const dernier = Math.max(0, ...publies, ...devant.map((x) => passageDe(x.dueAt) + 20 * MIN));
        const compte = (jour) => [...publies, ...devant.map((x) => x.dueAt)].filter((t) => dayKey(t, TZ) === jour).length;
        let t = premierPassage(Math.max(now, dernier ? dernier + c.ecartMinHeures * HEURE : 0), c);
        while (compte(dayKey(t, TZ)) >= c.maxPerDay) t = premierPassage(Date.parse(`${jourPlus(dayKey(t, TZ), 1)}T03:00:00Z`), c);
        assert.ok(dayKey(t, TZ) > limite, `abandon justifié (tour ${tour}, ${id}, limite ${limite}, départ possible ${new Date(t).toISOString()})`);
      }
    }

    const photo = items.map((q) => `${q.status} ${q.dueAt}`);
    const encore = ordonnerFile({ items, historique, canaux: adaptes, now: now + MIN, timeZone: TZ, rng, scores });
    assert.deepEqual(items.map((q) => `${q.status} ${q.dueAt}`), photo, `stable (tour ${tour}) : ${encore.map((c) => `${c.channel} ${c.raison}`).join(' | ')}`);
  }
});

// ── Les cas de la relecture du 14/12/2026 ──

// passages du robot contenus dans un créneau, le mardi 15/12/2026
const passagesDuCreneau = ([debut, fin]) => {
  const liste = [];
  for (let t = at('2026-12-14T23:00:00Z'); t < at('2026-12-15T23:00:00Z'); t += MIN) {
    if (!PASSAGES.includes(new Date(t).getUTCMinutes())) continue;
    const m = min(paris(t));
    if (m >= min(debut) && m <= min(fin)) liste.push(t);
  }
  return liste;
};

test('un post part au passage où il est prévu, même au dernier passage de son créneau', () => {
  // le passage en cours n'est plus proposé par le calcul : sans garde, le post était renvoyé au créneau suivant
  for (const id of ['instagram', 'facebook', 'bluesky', 'threads']) {
    const canal = canalAdapte(canaux[id], 20);
    for (const creneau of canal.creneaux) {
      for (const passage of passagesDuCreneau(creneau)) {
        const q = post(id, passage + 3 * MIN, { paru: '2026-12-10T08:00:00Z' });
        const autre = post(id, passage + 2 * JOUR, { paru: '2026-12-09T08:00:00Z' });
        // au début du passage, après la publication des autres réseaux, puis juste avant le passage suivant
        for (const [i, now] of [passage + 7e3, passage + 2 * MIN, passage + 16 * MIN].entries()) {
          const changements = ordonnerFile({ items: [q, autre], canaux: { [id]: canal }, now, timeZone: TZ, rng: zero });
          const ou = `${id} ${creneau.join('–')} à ${paris(passage)}`;
          assert.equal(q.dueAt, passage + 3 * MIN, ou);
          assert.ok(!changements.some((c) => c.titre === q.article.title), `${ou} : il ne bouge pas`);
          if (i) assert.deepEqual(changements, [], `${ou} : plus rien ne bouge`);
        }
      }
    }
  }
});

test('trois sujets datés de même limite : le troisième part pressé, à son rang, et personne ne recule ensuite', () => {
  const now = at('2026-12-14T09:05:00Z'); // 10 h 05
  const d1 = post('instagram', now + 5 * JOUR, { paru: '2026-12-10T08:00:00Z', perime: '2026-12-15' });
  const d2 = post('instagram', now + 6 * JOUR, { paru: '2026-12-09T08:00:00Z', perime: '2026-12-15' });
  const d3 = post('instagram', now + 7 * JOUR, { paru: '2026-12-08T08:00:00Z', perime: '2026-12-15' });
  const e1 = post('instagram', now + 8 * JOUR, { paru: '2026-12-07T08:00:00Z' });
  const e2 = post('instagram', now + 9 * JOUR, { paru: '2026-12-06T08:00:00Z' });
  const items = [e2, d3, e1, d2, d1];
  const canal = canalAdapte(ig, chargeDe('instagram', items, [], now, TZ)); // 5 posts : trois créneaux
  assert.equal(canal.maxPerDay, 3);
  ordonnerFile({ items, canaux: { instagram: canal }, now, timeZone: TZ, rng: zero });
  const heures = () => items.map((q) => `${q.article.title} ${dayKey(q.dueAt, TZ).slice(8)} ${paris(q.dueAt)}`).sort();
  const prevu = [d1, d2, d3, e1, e2].map((q) => `${dayKey(q.dueAt, TZ).slice(8)} ${paris(q.dueAt)}`);
  assert.deepEqual(prevu, ['14 12:03', '14 18:03', '14 20:23', '15 07:23', '15 12:03']);
  assert.deepEqual([d1.presse, d2.presse, d3.presse], [undefined, undefined, true]);
  // aux passages suivants, le sujet pressé ne passe pas devant ceux qui étaient prévus avant lui
  const photo = heures();
  for (const plusTard of [20 * MIN, 55 * MIN, 115 * MIN + 7e3]) {
    assert.deepEqual(ordonnerFile({ items, canaux: { instagram: canal }, now: now + plusTard, timeZone: TZ }), [], `+${plusTard / MIN} min`);
    assert.deepEqual(heures(), photo);
  }
});

test('sujet daté sans place avant sa date : il ne part pas, les autres gardent leur heure', () => {
  const now = at('2026-12-14T09:05:00Z');
  const d1 = post('instagram', '2026-12-14T11:03:00Z', { paru: '2026-12-10T08:00:00Z', perime: '2026-12-15' });
  const d2 = post('instagram', '2026-12-14T17:03:00Z', { paru: '2026-12-09T08:00:00Z', perime: '2026-12-15' });
  const d3 = post('instagram', '2026-12-15T11:03:00Z', { paru: '2026-12-08T08:00:00Z', perime: '2026-12-15' });
  // deux créneaux, deux posts par jour : le troisième ne tient ni dans un créneau ni au plus vite
  const changements = ordonnerFile({ items: [d1, d2, d3], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.deepEqual([d1, d2].map((q) => paris(q.dueAt)), ['12:03', '18:03']);
  assert.equal(d3.status, 'perime');
  assert.match(d3.raison, /plus de place/);
  assert.deepEqual(changements.map((c) => [c.titre, c.abandonne]), [[d3.article.title, true]]);
});

test('une actualité chaude datée prévue trop tard est ramenée au premier passage, pas abandonnée', () => {
  const now = at('2026-12-14T10:07:00Z');
  const q = post('threads', '2026-12-18T09:28:00Z', { paru: '2026-12-04T08:00:00Z', perime: '2026-12-16', nature: 'actu_chaude' });
  ordonnerFile({ items: [q], canaux: { threads: canaux.threads }, now, timeZone: TZ, rng: zero });
  assert.equal(q.status, 'pending');
  assert.equal(`${dayKey(q.dueAt, TZ)} ${paris(q.dueAt)}`, '2026-12-14 11:23');
});

test('le post en règle qui part à ce passage garde sa place, même si l’ordre vient de changer', () => {
  const now = at('2026-12-14T11:00:07Z'); // 12 h 00, passage en cours
  // « a » vient de passer les 48 h : il devient un ancien, moins bien classé que « b »
  const a = post('instagram', '2026-12-14T11:03:00Z', { paru: '2026-12-12T10:59:00Z' });
  const b = post('instagram', '2026-12-14T17:03:00Z', { paru: '2026-12-08T08:00:00Z' });
  const scores = { [a.guid]: 0.2, [b.guid]: 3 };
  assert.ok(ordreDePassage({ now, timeZone: TZ, scores })(b, a) < 0, 'dans l’ordre, b passe avant a');
  assert.deepEqual(ordonnerFile({ items: [a, b], canaux: { instagram: ig }, now, timeZone: TZ, scores }), []);
  assert.deepEqual([a, b].map((q) => paris(q.dueAt)), ['12:03', '18:03']);
  // hors des règles (créneau déjà servi aujourd'hui), il n'est pas protégé
  const historique = [{ channel: 'instagram', at: '2026-12-14T11:01:00Z' }];
  ordonnerFile({ items: [a, b], historique, canaux: { instagram: ig }, now, timeZone: TZ, scores, rng: zero });
  assert.deepEqual([b, a].map((q) => `${dayKey(q.dueAt, TZ).slice(8)} ${paris(q.dueAt)}`), ['14 18:03', '15 12:03']);
});

test('créneau de renfort refermé : le post rejoint un créneau de base, sans « heure recalculée »', () => {
  const now = at('2026-12-14T23:05:00Z'); // minuit passé : la charge du jour repart de zéro
  const q = post('instagram', '2026-12-15T06:23:00Z', { paru: '2026-12-10T08:00:00Z' }); // 7 h 23, créneau de renfort
  const changements = ordonnerFile({ items: [q], canaux: { instagram: canalAdapte(ig, 1) }, now, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(q.dueAt, TZ)} ${paris(q.dueAt)}`, '2026-12-15 12:03');
  assert.match(changements[0].raison, /renfort/);
  assert.equal(q.raison, undefined);
  assert.equal(q.prevuInitialement, undefined);
});

test('file de plus de sept jours : un sujet daté lointain attend son tour, puis passe en tête à temps', () => {
  const now = at('2026-12-14T05:05:00Z');
  const anciens = Array.from({ length: 40 }, (_, i) => post('instagram', now + (i + 1) * 6 * HEURE, { paru: at('2026-12-10T08:00:00Z') - i * HEURE }));
  const salon = post('instagram', now + 30 * JOUR, { paru: '2026-11-20T08:00:00Z', perime: '2026-12-24' }); // limite : le 23
  const items = [...anciens, salon];
  const canal = canalAdapte(ig, chargeDe('instagram', items, [], now, TZ));
  ordonnerFile({ items, canaux: { instagram: canal }, now, timeZone: TZ, rng: zero });
  assert.equal(salon.status, 'pending', 'loin de sa fin : ni pressé ni abandonné');
  assert.equal(salon.presse, undefined);
  assert.equal(Math.max(...items.map((q) => q.dueAt)), salon.dueAt, 'le plus ancien : en dernier');
  // trois jours plus tard, sa fin est à moins de 7 jours : premier créneau libre
  const plusTard = at('2026-12-17T05:05:00Z');
  ordonnerFile({ items, canaux: { instagram: canal }, now: plusTard, timeZone: TZ, rng: zero });
  assert.equal(`${dayKey(salon.dueAt, TZ)} ${paris(salon.dueAt)}`, '2026-12-17 07:23');
  assert.equal(salon.presse, undefined);
});

// ── Comme le robot : ordonner, publier ce qui est dû, ordonner — passage après passage ──

test('enchaîné sur huit jours : ce qui est annoncé pour un passage part à ce passage, rien après sa date, aucun jour creux', () => {
  const ids = ['instagram', 'facebook'];
  const rng = graine(7);
  const debut = at('2026-12-14T05:00:00Z'); // lundi 6 h
  const fin = debut + 8 * JOUR;
  const queue = [];
  const history = [];
  let k = 0;
  const article = (quand, perime) => {
    k++;
    return ids.map((channel) => ({ guid: `s${k}`, channel, dueAt: quand + 3 * JOUR, status: 'pending', nouveau: true, article: { title: `s${k}`, date: quand - 10 * MIN }, dossier: { nature: 'actu', ...(perime ? { perime } : {}) } }));
  };
  // réserve de départ : 9 articles anciens ; puis de 0 à 4 articles par jour, dont trois sujets datés
  for (let i = 0; i < 9; i++) queue.push(...article(debut - (2 + i) * JOUR - i * HEURE));
  const arrivees = [
    ['2026-12-14T10:10:00Z'], ['2026-12-14T15:30:00Z', '2026-12-15'],
    ['2026-12-15T07:10:00Z'], ['2026-12-15T09:40:00Z'], ['2026-12-15T16:50:00Z', '2026-12-18'], ['2026-12-15T20:35:00Z', '2026-12-16'],
    ['2026-12-16T06:30:00Z'], ['2026-12-16T08:15:00Z'], ['2026-12-16T13:05:00Z'], ['2026-12-16T18:45:00Z'],
    ['2026-12-17T11:25:00Z'],
  ].map(([quand, perime]) => ({ quand: at(quand), perime }));
  const dates = new Map(); // guid → limite
  const scores = {};
  // comme le robot : le réglage de chaque réseau est fixé une fois par passage
  const figes = new Map();
  const canauxDuJour = (quand) => {
    const cle = passageDe(quand);
    if (!figes.has(cle)) figes.set(cle, Object.fromEntries(ids.map((id) => [id, canalElargi({ channel: canaux[id], id, items: queue, historique: history, now: quand, timeZone: TZ, scores })])));
    return figes.get(cle);
  };
  const enAttente = () => queue.filter((q) => q.status === 'pending');
  const ordonner = (quand) => ordonnerFile({ items: enAttente(), historique: history, canaux: canauxDuJour(quand), now: quand, timeZone: TZ, scores, rng });
  let annonce = new Map();
  const debutDeJour = new Map(); // « jour réseau » → posts en attente au premier passage

  for (let passage = debut; passage < fin; passage += 20 * MIN) {
    if (!PASSAGES.includes(new Date(passage).getUTCMinutes())) continue;
    const now = passage + 7e3;
    for (const a of arrivees.filter((x) => !x.fait && x.quand <= now)) {
      a.fait = true;
      const posts = article(a.quand, a.perime);
      if (a.perime) dates.set(posts[0].guid, jourLimite(posts[0], TZ));
      queue.push(...posts);
    }
    const jour = dayKey(now, TZ);
    for (const id of ids) if (!debutDeJour.has(`${jour} ${id}`)) debutDeJour.set(`${jour} ${id}`, enAttente().filter((q) => q.channel === id).length);
    const attendus = enAttente().filter((q) => annonce.has(q) && passageDe(annonce.get(q)) === passage);
    ordonner(now);
    const canauxPasse = canauxDuJour(now);
    let fini = now;
    for (const id of ids) {
      const canal = canauxPasse[id];
      const item = enAttente().filter((q) => q.channel === id && passageDe(q.dueAt) <= now).sort((a, b) => a.dueAt - b.dueAt)[0];
      if (!item) continue;
      const quand = Math.max(now, item.dueAt);
      const lieu = `${id} ${item.guid} le ${jour} à ${paris(quand)}`;
      const dernier = Math.max(0, ...history.filter((e) => e.channel === id).map((e) => Date.parse(e.at)));
      // les filets du robot ne doivent jamais servir : la file est déjà en règle
      assert.ok(countToday(history, id, now, TZ) < canal.maxPerDay, `plafond du jour (${lieu})`);
      assert.equal(recheck({ now: quand, lastAt: dernier, channel: canal, timeZone: TZ, nature: natureDe(item) }), null, `horaire refusé au moment de publier (${lieu})`);
      assert.ok(!isQuiet(quand, canal.quietHours, TZ), `jamais la nuit (${lieu})`);
      if (dernier) assert.ok(quand - dernier >= canal.ecartMinHeures * HEURE, `écart minimum (${lieu})`);
      if (dates.has(item.guid)) assert.ok(dayKey(quand, TZ) <= dates.get(item.guid), `jamais après sa date (${lieu})`);
      assert.ok(!history.some((e) => e.guid === item.guid && e.channel === id), `jamais deux fois (${lieu})`);
      if (annonce.has(item)) assert.equal(item.dueAt, annonce.get(item), `parti à l’heure annoncée (${lieu})`);
      history.push({ guid: item.guid, channel: id, at: new Date(quand).toISOString() });
      queue.splice(queue.indexOf(item), 1);
      fini = Math.max(fini, quand);
    }
    for (const q of attendus) assert.ok(!queue.includes(q), `annoncé pour ${paris(passage)} le ${jour}, pas parti : ${q.channel} ${q.guid}`);
    ordonner(fini + 30e3);
    annonce = new Map(enAttente().map((q) => [q, q.dueAt]));
    if (arrivees.every((x) => x.fait) && !annonce.size) break;
  }

  // bilan : tout est parti, sauf les sujets datés qui n'avaient plus de place
  const restes = queue.filter((q) => q.status !== 'perime');
  assert.deepEqual(restes.map((q) => `${q.channel} ${q.guid}`), [], 'la file est vide');
  for (const q of queue) assert.ok(dates.has(q.guid), `seul un sujet daté peut être abandonné (${q.guid})`);
  for (const id of ids) {
    const parJour = {};
    for (const e of history.filter((x) => x.channel === id)) parJour[dayKey(Date.parse(e.at), TZ)] = (parJour[dayKey(Date.parse(e.at), TZ)] ?? 0) + 1;
    for (const [jour, total] of Object.entries(parJour)) assert.ok(total <= 4, `${id} ${jour} : ${total} posts`);
    assert.ok(Math.max(...Object.values(parJour)) >= 3, `${id} : la file pleine ouvre un créneau de renfort`);
    // aucun jour creux : tant qu'il reste des posts le matin, les créneaux de base sont servis
    for (const [cle, attente] of debutDeJour) {
      const [jour, reseau] = cle.split(' ');
      if (reseau !== id || jour === dayKey(debut, TZ)) continue;
      assert.ok((parJour[jour] ?? 0) >= Math.min(canaux[id].maxPerDay, attente), `${id} ${jour} : ${parJour[jour] ?? 0} parti(s) pour ${attente} en attente`);
    }
  }
});

// ── Les cas de la seconde relecture du 14/12/2026 ──

test('créneaux réglés depuis le dashboard : un renfort qui ne tient plus avec eux ne s’ouvre jamais', () => {
  assert.deepEqual(renfortsOuvrables(ig).map((r) => r.des), [5, 13], 'référence : tous, dans l’ordre de leur seuil');
  // le créneau de midi avancé à 9 h : le renfort du matin (7 h 20 – 8 h 30) serait à moins de 2 h
  const avance = { ...ig, creneaux: [['09:00', '10:30'], ['18:00', '19:30']] };
  assert.deepEqual(renfortsOuvrables(avance).map((r) => r.creneau[0]), ['21:30']);
  assert.equal(canalAdapte(avance, 5), avance, 'à 5 posts : rien à ouvrir, le réglage tel quel');
  assert.equal(canalAdapte(avance, 300).maxPerDay, 3);
  // déjà quatre posts par jour : aucun renfort ; un renfort dans la nuit ou mal écrit est ignoré
  assert.deepEqual(renfortsOuvrables({ ...canaux.threads, maxPerDay: 4 }), []);
  assert.deepEqual(renfortsOuvrables({ ...ig, creneauxRenfort: [{ des: 5, creneau: ['06:00', '07:30'] }, { des: 6, creneau: ['22:00', '23:30'] }] }), []);
  const abime = { ...ig, creneauxRenfort: [{ des: 5 }, null, { des: 'x', creneau: ['07:20', '08:30'] }, { des: 6, creneau: ['08:30', '07:20'] }, { des: 7, creneau: ['07:20', '08:30'] }] };
  assert.deepEqual(renfortsOuvrables(abime).map((r) => r.des), [7]);
  const q = post('instagram', '2026-12-15T06:23:00Z');
  assert.doesNotThrow(() => ordonnerFile({ items: [q], canaux: { instagram: canalAdapte(abime, 1) }, now: at('2026-12-14T10:00:00Z'), timeZone: TZ, rng: zero }));
});

test('sujets datés à minuit : la charge retombe, mais le créneau de renfort reste ouvert pour eux', () => {
  const historique = [{ guid: 'x1', channel: 'instagram', at: '2026-12-14T11:05:00Z' }, { guid: 'x2', channel: 'instagram', at: '2026-12-14T17:05:00Z' }];
  // trois sujets dont la fin est mercredi : limite mardi
  const items = [0, 1, 2].map((i) => post('instagram', '2026-12-20T11:00:00Z', { paru: `2026-12-12T0${8 + i}:00:00Z`, perime: '2026-12-16' }));
  const lundiSoir = at('2026-12-14T21:20:07Z');
  const regle = (now) => canalElargi({ channel: ig, id: 'instagram', items, historique, now, timeZone: TZ });
  ordonnerFile({ items, historique, canaux: { instagram: regle(lundiSoir) }, now: lundiSoir, timeZone: TZ, rng: zero });
  assert.deepEqual(items.map((q) => `${dayKey(q.dueAt, TZ).slice(8)} ${paris(q.dueAt)}`).sort(), ['15 07:23', '15 12:03', '15 18:03']);
  // mardi 0 h : 3 posts en attente, plus rien de publié « aujourd'hui »
  const minuit = at('2026-12-14T23:00:07Z');
  assert.equal(chargeDe('instagram', items, historique, minuit, TZ), 3);
  const copies = items.map((q) => ({ ...q }));
  const sansElargir = ordonnerFile({ items: copies, historique, canaux: { instagram: canalAdapte(ig, 3) }, now: minuit, timeZone: TZ, rng: zero });
  assert.ok(sansElargir.some((c) => c.abandonne), 'avec les seuls créneaux de base, un sujet serait perdu');
  const canal = regle(minuit);
  assert.equal(canal.maxPerDay, 3, 'le renfort du matin reste ouvert');
  assert.deepEqual(ordonnerFile({ items, historique, canaux: { instagram: canal }, now: minuit, timeZone: TZ, rng: zero }), [], 'rien ne bouge');
});

test('deux sujets datés le matin de leur dernier jour : un créneau de renfort s’ouvre plutôt que d’en perdre un', () => {
  const now = at('2026-12-14T09:00:07Z'); // 10 h : le créneau du matin de Facebook est passé
  const fb = canaux.facebook;
  const items = [post('facebook', '2026-12-15T07:00:00Z', { paru: '2026-12-14T08:30:00Z', perime: '2026-12-15' }), post('facebook', '2026-12-15T19:00:00Z', { paru: '2026-12-14T08:40:00Z', perime: '2026-12-15' })];
  assert.equal(canalElargi({ channel: fb, id: 'facebook', items: [post('facebook', now)], now, timeZone: TZ }), fb, 'sans sujet daté : le réglage de base, tel quel');
  const copies = items.map((q) => ({ ...q }));
  assert.ok(ordonnerFile({ items: copies, canaux: { facebook: canalAdapte(fb, 2) }, now, timeZone: TZ, rng: zero }).some((c) => c.abandonne), 'à deux créneaux, le second serait perdu');
  const canal = canalElargi({ channel: fb, id: 'facebook', items, now, timeZone: TZ });
  assert.equal(canal.maxPerDay, 3);
  assert.ok(!canal.cedeAuxDates);
  const changements = ordonnerFile({ items, canaux: { facebook: canal }, now, timeZone: TZ, rng: zero });
  assert.ok(!changements.some((c) => c.abandonne));
  assert.deepEqual(items.map((q) => `${dayKey(q.dueAt, TZ).slice(8)} ${paris(q.dueAt)}`).sort(), ['14 13:03', '14 20:03']);
});

test('sujet daté arrivé pendant qu’un post part : le post garde sa place, sauf si le sujet serait perdu', () => {
  // Instagram, 18 h : L part à 18 h 07 ; D (marché demain) arrive. Il reste du temps ce soir : L n'est pas dérangé
  const now = at('2026-12-14T17:00:07Z');
  const L = post('instagram', '2026-12-14T17:07:00Z', { paru: '2026-12-09T08:00:00Z' });
  const D = post('instagram', '2026-12-15T17:00:00Z', { paru: '2026-12-14T16:50:00Z', perime: '2026-12-15', nouveau: true });
  const historique = [{ guid: 'x1', channel: 'instagram', at: '2026-12-14T11:05:00Z' }];
  const canal = canalElargi({ channel: ig, id: 'instagram', items: [L, D], historique, now, timeZone: TZ });
  assert.ok(!canal.cedeAuxDates);
  ordonnerFile({ items: [L, D], historique, canaux: { instagram: canal }, now, timeZone: TZ, rng: zero });
  assert.equal(paris(L.dueAt), '18:07');
  assert.equal(`${dayKey(D.dueAt, TZ).slice(8)} ${paris(D.dueAt)}`, '14 20:23', 'D part ce soir, pressé');

  // Facebook, 20 h : après L (20 h 03), l'écart de 3 h mène dans la nuit. En dernier recours, L cède sa place
  const soir = at('2026-12-14T19:00:07Z');
  const fb = canaux.facebook;
  const L2 = post('facebook', '2026-12-14T19:03:00Z', { paru: '2026-12-09T08:00:00Z' });
  const D2 = post('facebook', '2026-12-15T07:00:00Z', { paru: '2026-12-14T18:50:00Z', perime: '2026-12-15', nouveau: true });
  const canal2 = canalElargi({ channel: fb, id: 'facebook', items: [L2, D2], now: soir, timeZone: TZ });
  assert.equal(canal2.cedeAuxDates, true);
  const changements = ordonnerFile({ items: [L2, D2], canaux: { facebook: canal2 }, now: soir, timeZone: TZ, rng: zero });
  assert.ok(!changements.some((c) => c.abandonne));
  assert.equal(`${dayKey(D2.dueAt, TZ).slice(8)} ${paris(D2.dueAt)}`, '14 20:23');
  assert.equal(`${dayKey(L2.dueAt, TZ).slice(8)} ${paris(L2.dueAt)}`, '15 08:03', 'L glisse au créneau suivant, rien n’est perdu');
  // au passage suivant, plus rien à sauver : le réglage redevient ordinaire et rien ne bouge
  const apres = at('2026-12-14T19:20:07Z');
  const canal3 = canalElargi({ channel: fb, id: 'facebook', items: [L2, D2], now: apres, timeZone: TZ });
  assert.ok(!canal3.cedeAuxDates);
  assert.deepEqual(ordonnerFile({ items: [L2, D2], canaux: { facebook: canal3 }, now: apres, timeZone: TZ, rng: zero }), []);
});

test('sujet pressé dont la date est repoussée à plus de sept jours : il retourne aux créneaux', () => {
  const now = at('2026-12-14T10:00:07Z');
  const q = post('instagram', '2026-12-14T19:23:00Z', { paru: '2026-12-10T08:00:00Z', perime: '2027-01-20', presse: true });
  ordonnerFile({ items: [q], canaux: { instagram: ig }, now, timeZone: TZ, rng: zero });
  assert.ok(!q.presse);
  assert.equal(natureDe(q), 'actu');
  assert.equal(paris(q.dueAt), '12:03');
});

test('un créneau qui finit pile au début de la nuit : son dernier passage n’est jamais proposé', () => {
  const tard = { ...canaux.facebook, creneaux: [['08:00', '09:30'], ['20:20', '22:00']], creneauxRenfort: [] };
  const now = at('2026-12-14T18:00:07Z');
  assert.equal(paris(planDueAt({ now, channel: tard, timeZone: TZ, rng: () => 0.999 })), '21:20');
  // un post resté à 22 h 03 (ancienne file) est recalculé, jamais publié la nuit
  const q = post('facebook', '2026-12-14T21:03:00Z');
  const changements = ordonnerFile({ items: [q], canaux: { facebook: tard }, now, timeZone: TZ, rng: () => 0.999 });
  assert.match(changements[0].raison, /heures creuses/);
  assert.ok(!isQuiet(q.dueAt, tard.quietHours, TZ));
});

test('date d’article illisible : comme sans date, et le passage ne tombe pas', () => {
  assert.equal(jourLimite({ article: { date: 'hier' }, dossier: { perime: '2026-12-20' } }, TZ), '2026-12-19');
  assert.equal(jourLimite({ article: { date: '2026-12-20T08:00:00Z' }, dossier: { perime: '2026-12-20' } }, TZ), '2026-12-20', 'une date en texte lisible compte');
  const q = { ...post('instagram', '2026-12-15T11:03:00Z', { perime: '2026-12-20' }), article: { title: 'x', date: 'hier' } };
  assert.doesNotThrow(() => ordonnerFile({ items: [q], canaux: { instagram: ig }, now: at('2026-12-14T10:00:00Z'), timeZone: TZ, rng: zero }));
});

test('la file ne bouge pas d’un appel au suivant quand la minute du post précédent vient d’être tirée', () => {
  // Threads, renfort 16 h – 17 h ouvert ; actualité chaude au passage de 15 h 20, minute pas encore tirée
  const now = at('2026-12-14T14:05:07Z');
  const canal = canalAdapte(canaux.threads, 10);
  const U = post('threads', '2026-12-14T14:20:00Z', { paru: '2026-12-14T14:00:00Z', nature: 'actu_chaude', nouveau: true });
  const Q = post('threads', '2026-12-15T06:03:00Z', { paru: '2026-12-13T08:00:00Z' });
  const rng = () => 0.2;
  ordonnerFile({ items: [U, Q], canaux: { threads: canal }, now, timeZone: TZ, rng });
  const photo = [U.dueAt, Q.dueAt];
  assert.deepEqual(ordonnerFile({ items: [U, Q], canaux: { threads: canal }, now: now + MIN, timeZone: TZ, rng }), []);
  assert.deepEqual([U.dueAt, Q.dueAt], photo);
});
