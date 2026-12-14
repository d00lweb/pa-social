import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prochainCandidat, preparerReels, reelPret, traceReel, fichiersReel, baseDe, estReel } from '../src/channels/reels.mjs';
import { controler, refusDossier, lieuDuReel, mettreEnForme, nomImage, empreinte, lireReglages, photosDuReel, construireReel, reelEcarte, PLAN_V, REELS, LIMITES } from '../src/brain/reel.mjs';
import { minutage } from '../src/media/reel.mjs';
import { cadre, jetons } from '../src/media/miniature.mjs';
import { deuxLignes, largeur, REGLES } from '../src/media/accroche.mjs';
import { lireApprouvees, aPrendre, choisirMusique, musiquesRecentes, musiqueApprouvee } from '../src/media/musique.mjs';
import { publierReel, REEL_INVITES_MAX } from '../src/channels/instagram.mjs';
import { GraphError } from '../src/channels/meta-graph.mjs';
import { reelAEnvoyer, prochaineEcheanceReel, partagerReel, attendreEtPartagerReel, cleReel, aEnvoyer, REEL_DELAI } from '../src/channels/stories.mjs';
import { reinitialiser, etatDesProblemes } from '../src/channels/problemes.mjs';
import { partageReel, COMPTES_REEL_MAX } from '../src/channels/messages.mjs';

// 14/12/2026, test de trois semaines : un Reel par jour au plus, pour un article d'au moins 3 photos ; il
// remplace le carrousel de cet article. La vidéo est fabriquée à part : au moindre doute, le carrousel part.

const MIN = 60_000;
const H = 60 * MIN;
const now = Date.parse('2026-12-15T08:00:00Z'); // 9 h à Paris
const post = (guid, dans, extra = {}) => ({ guid, channel: 'instagram', status: 'pending', dueAt: now + dans, article: { guid, title: `Article ${guid}`, date: now - H, link: `https://site.fr/${guid}/` }, dossier: {}, ...extra });
const reelPublie = (guid, at, extra = {}) => ({ guid, channel: 'instagram', format: 'reel', at: new Date(at).toISOString(), titre: `Article ${guid}`, lienPost: `https://www.instagram.com/reel/${guid}/`, ...extra });
const muet = () => {};

// Les tests passent leurs propres réglages (parJour, plansMax) : changer config/reels.json ne fait jamais échouer
// npm test, donc ne bloque jamais les publications.
const UN = { parJour: 1 };

test('réglages : un fichier mal écrit coupe les Reels sans rien casser, les règles de la rédaction ne se dépassent pas', () => {
  const calme = console.error;
  console.error = () => {};
  try {
    assert.equal(lireReglages('{ "actif": true, ').actif, false, 'fichier tronqué : coupé');
    assert.equal(lireReglages('').actif, false, 'fichier absent : coupé');
  } finally { console.error = calme; }
  const r = lireReglages(JSON.stringify({ actif: true, photosMin: 1, plansMax: 9, dureeMax: 60, parJour: 12, appelsParJour: 99 }));
  assert.deepEqual([r.actif, r.photosMin, r.plansMax, r.dureeMax, r.parJour, r.appelsParJour], [true, 3, 5, 25, 3, 8]);
  assert.equal(lireReglages('{"actif":"oui"}').actif, false, 'seul true ouvre');
  assert.equal(typeof REELS.actif, 'boolean');
  assert.ok(REELS.photosMin >= 3 && REELS.plansMax <= 5 && REELS.dureeMax <= 25);
});

test('le candidat : le premier post Instagram qui part dans plus d’une heure et moins de 48 h', () => {
  const file = [post('a', 40 * MIN), post('b', 2 * H), post('c', 5 * H), { ...post('t', 1 * H), channel: 'threads' }];
  assert.equal(prochainCandidat({ queue: file, now, ...UN }).guid, 'b', 'celui qui part dans l’heure n’aurait pas sa vidéo à temps');
  assert.equal(prochainCandidat({ queue: [post('z', 60 * H)], now, ...UN }), null, 'trop loin : la file bougera d’ici là');
  assert.equal(prochainCandidat({ queue: [post('b', 2 * H, { reel: { non: 'x' } }), post('c', 5 * H)], now, ...UN }).guid, 'c', 'déjà examiné : on ne redemande pas');
  assert.equal(prochainCandidat({ queue: [post('b', 2 * H, { status: 'blocked' })], now, ...UN }), null);
});

test('un Reel par jour : un Reel déjà sorti ou déjà prévu retient sa journée', () => {
  const demain = 26 * H;
  const file = [post('b', 2 * H), post('c', 5 * H), post('d', demain)];
  assert.equal(prochainCandidat({ queue: file, history: [reelPublie('x', now - 2 * H)], now, ...UN }).guid, 'd', 'Reel sorti ce matin : le suivant sera demain');
  const prevu = [post('b', 2 * H, { reel: { plan: {} } }), post('c', 5 * H), post('d', demain)];
  assert.equal(prochainCandidat({ queue: prevu, now, ...UN }).guid, 'd', 'un plan en attente compte pour son jour');
  assert.equal(prochainCandidat({ queue: prevu.slice(0, 2), now, ...UN }), null);
  // un Reel d'hier ne retient pas aujourd'hui
  assert.equal(prochainCandidat({ queue: file, history: [reelPublie('x', now - 20 * H)], now, ...UN }).guid, 'b');
});

test('article écarté par la rédaction : jamais candidat, plan ignoré, sa journée libérée, vidéo jamais publiée', async () => {
  // la liste : adresse (avec ou sans barre finale) ou guid, sous forme d'objet ou de texte
  const liste = lireReglages(JSON.stringify({ ecartes: [{ adresse: 'https://site.fr/b/', le: '2026-12-14' }, 'https://site.fr/z', { autre: 1 }, null] })).ecartes;
  assert.deepEqual(liste, ['https://site.fr/b', 'https://site.fr/z']);
  assert.deepEqual(lireReglages('{}').ecartes, []);
  const ecarte = (a) => reelEcarte(a, liste);
  assert.deepEqual([ecarte({ link: 'https://site.fr/b/' }), ecarte({ link: 'https://site.fr/b' }), ecarte({ guid: 'https://site.fr/z' }), ecarte({ link: 'https://site.fr/c/' }), ecarte(null)], [true, true, true, false, false]);
  // jamais candidat
  assert.equal(prochainCandidat({ queue: [post('b', 2 * H), post('c', 5 * H)], now, ...UN, ecarte }).guid, 'c');
  // son plan déjà fait ne retient plus la journée : un autre article du jour peut partir en Reel
  const prevu = [post('b', 2 * H, { reel: { plan: {} } }), post('c', 5 * H)];
  assert.equal(prochainCandidat({ queue: prevu, now, ...UN, ecarte: () => false }), null, 'sans écart : la journée est prise');
  assert.equal(prochainCandidat({ queue: prevu, now, ...UN, ecarte }).guid, 'c');
  // au moment de publier : la vidéo a beau être en ligne, c'est le carrousel qui part
  const pret = { reel: { plan: { titre: 'T', lieu: '' }, base: '20261215-0123abcd', empreinte: 'abcdef012345' }, article: { link: 'https://site.fr/b/' }, dueAt: now };
  const enLigne = { lire: async () => ({ v: PLAN_V, empreinte: 'abcdef012345' }), verifier: async () => {}, actif: true, now, parJour: 1, approuvee: () => true };
  assert.ok((await reelPret(pret, { ...enLigne, ecarte: () => false })).videoUrl);
  assert.equal((await reelPret(pret, { ...enLigne, ecarte })).raison, 'écarté par la rédaction');
});

test('préparation : coupée par défaut, un plan par passage, demandes au rédacteur plafonnées par jour', async () => {
  const plan = { photos: [1, 2, 3], miniature: { accroche: 'Accroche' } };
  const file = [post('b', 2 * H), post('c', 5 * H)];
  const memory = {};
  assert.equal(await preparerReels({ queue: file, history: [], memory, now, construire: async () => ({ plan, empreinte: 'e1', appels: 1 }), log: muet, actif: false, parJour: 1, plafond: 4 }), null);
  assert.equal(file[0].reel, undefined, 'coupé : rien ne change dans la file');
  const item = await preparerReels({ queue: file, history: [], memory, now, construire: async () => ({ plan, empreinte: 'e1', appels: 1 }), log: muet, actif: true, parJour: 1, plafond: 4 });
  assert.equal(item.guid, 'b');
  assert.deepEqual({ empreinte: item.reel.empreinte, base: item.reel.base }, { empreinte: 'e1', base: baseDe(item.article) });
  assert.equal(memory.reels.appels, 1);
  // le jour est pris : rien d'autre aujourd'hui
  let vus = 0;
  assert.equal(await preparerReels({ queue: file, history: [], memory, now, construire: async () => { vus += 1; return { non: 'x' }; }, log: muet, actif: true, parJour: 1, plafond: 4 }), null);
  assert.equal(vus, 0);
  // refus sans rédacteur (pas assez de photos) : noté, on passe au suivant (deux examens par passage au plus)
  const autre = [post('b', 2 * H), post('c', 5 * H), post('d', 6 * H)];
  await preparerReels({ queue: autre, history: [], memory: {}, now, construire: async () => ({ non: '2 photo(s) créditée(s), il en faut 3' }), log: muet, actif: true, parJour: 1, plafond: 4 });
  assert.deepEqual(autre.map((q) => Boolean(q.reel?.non)), [true, true, false]);
  // plafond du jour atteint : plus aucune demande
  const plein = { reels: { jour: '2026-12-15', appels: 4 } };
  await preparerReels({ queue: [post('b', 2 * H)], history: [], memory: plein, now, construire: async () => { vus += 1; return { non: 'x' }; }, log: muet, actif: true, parJour: 1, plafond: 4 });
  assert.equal(vus, 0, 'plafond atteint');
  // refus après une demande au rédacteur : un seul article par passage, et le reste du plafond lui est transmis
  const recus = [];
  const deux = [post('b', 2 * H), post('c', 5 * H)];
  const m = { reels: { jour: '2026-12-15', appels: 1 } };
  await preparerReels({ queue: deux, history: [], memory: m, now, construire: async (a, d, o) => { recus.push(o.essaisMax); return { non: 'textes refusés', appels: 3 }; }, log: muet, actif: true, parJour: 1, plafond: 4 });
  assert.deepEqual(recus, [3], 'trois essais restants, transmis ; le second article attend le passage suivant');
  assert.deepEqual([Boolean(deux[0].reel?.non), deux[1].reel], [true, undefined]);
  assert.equal(m.reels.appels, 4);
});

test('préparation : une panne passagère se réessaie trois fois, et ne casse jamais le passage', async () => {
  const file = [post('b', 2 * H)];
  const panne = async () => { throw new Error('réseau'); };
  for (const attendu of [{ essais: 1 }, { essais: 2 }]) {
    await preparerReels({ queue: file, history: [], memory: {}, now, construire: panne, log: muet, actif: true, parJour: 1, plafond: 4 });
    assert.deepEqual(file[0].reel, attendu);
  }
  await preparerReels({ queue: file, history: [], memory: {}, now, construire: panne, log: muet, actif: true, parJour: 1, plafond: 4 });
  assert.match(file[0].reel.non, /examen impossible/);
});

test('au moment de publier : la vidéo du bon plan, en ligne, sinon le carrousel', async () => {
  const item = post('b', 0, { reel: { plan: {}, empreinte: 'e1', base: '20261215-abcdef12' } });
  const fiche = { v: PLAN_V, empreinte: 'e1', duree: 20.2, plans: 4, musique: { id: '7', titre: 'T', artiste: 'A', download_url: 'secret' } };
  const ok = { lire: async () => fiche, verifier: async () => {}, actif: true, now, parJour: 1, approuvee: (id) => id === '7' };
  const pret = await reelPret(item, ok);
  // vidéo montée avec une musique que la rédaction n'a pas validée (ou plus) : le carrousel part
  assert.match((await reelPret(item, { ...ok, approuvee: () => false })).raison, /musique non validée/);
  assert.match((await reelPret(item, { ...ok, lire: async () => ({ ...fiche, musique: null }) })).raison, /musique non validée/);
  assert.match(pret.videoUrl, /\/20261215-abcdef12-reel\.mp4$/);
  assert.match(pret.coverUrl, /\/20261215-abcdef12-reel\.jpg$/);
  assert.equal(await reelPret(item, { ...ok, actif: false }), null);
  assert.equal(await reelPret(post('c', 0), ok), null, 'pas de plan : rien à vérifier');
  assert.match((await reelPret(item, { ...ok, lire: async () => null })).raison, /pas encore fabriquée/);
  assert.match((await reelPret(item, { ...ok, lire: async () => ({ ...fiche, empreinte: 'autre' }) })).raison, /autre plan/);
  assert.match((await reelPret(item, { ...ok, lire: async () => ({ v: PLAN_V, empreinte: 'e1', refus: 'miniature illisible' }) })).raison, /miniature illisible/);
  assert.match((await reelPret(item, { ...ok, verifier: async () => { throw new Error('404 text/html'); } })).raison, /illisible/);
  assert.match((await reelPret(item, { ...ok, lire: async () => { throw new Error('délai'); } })).raison, /illisible/);
  assert.match((await reelPret(item, { ...ok, history: [reelPublie('x', now - H)] })).raison, /déjà sorti/);
  // le dossier qui part n'est plus celui du plan (titre réécrit, lieu changé, sujet devenu sensible) : carrousel
  const planifie = { ...item, reel: { ...item.reel, plan: { titre: 'Titre du plan', lieu: 'Arcachon' } } };
  const dossier = { source: 'ia', visuel: { titre: 'Titre du plan' }, tags: { ton: 'normal' }, rubrique: 'Insolite', commune: 'Arcachon' };
  assert.ok((await reelPret(planifie, { ...ok, dossier })).videoUrl, 'même titre, même lieu : le Reel part');
  assert.match((await reelPret(planifie, { ...ok, dossier: { ...dossier, visuel: { titre: 'Titre réécrit' } } })).raison, /dossier réécrit/);
  assert.match((await reelPret(planifie, { ...ok, dossier: { ...dossier, commune: 'Pons' } })).raison, /dossier réécrit/);
  assert.match((await reelPret(planifie, { ...ok, dossier: { ...dossier, sensible: true } })).raison, /dossier réécrit/);
  assert.match((await reelPret({ ...item, reel: { ...item.reel, base: '../ailleurs' } }, ok)).raison, /plan illisible/);
  // ce que l'historique garde : rien de privé, pas d'adresse de téléchargement
  const trace = traceReel(pret, ['fest', 'ville']);
  assert.deepEqual(trace.musique, { id: '7', titre: 'T', artiste: 'A' });
  assert.deepEqual([trace.duree, trace.plans, trace.aMentionner], [20.2, 4, ['fest', 'ville']]);
  assert.deepEqual(fichiersReel('x'), { video: 'x-reel.mp4', miniature: 'x-reel.jpg', fiche: 'x-reel.json' });
  assert.ok(estReel(reelPublie('x', now)) && !estReel({ channel: 'instagram', format: null }) && !estReel({ channel: 'facebook', format: 'reel' }));
});

test('photos : un site muet n’est pas un refus définitif', async () => {
  const article = { guid: 'g', link: 'https://site.fr/a/', image: 'https://site.fr/u/une.jpg' };
  const muet2 = await photosDuReel(article, { lire: async () => { throw new Error('503'); }, credit: async () => '', charger: async () => null });
  assert.deepEqual([muet2.ok, muet2.provisoire], [false, true]);
  const peu = await photosDuReel(article, { lire: async () => ({ images: [{ src: 'https://site.fr/u/a.jpg', credit: '© A' }] }), credit: async () => '© Une', charger: async () => null });
  assert.deepEqual([peu.ok, peu.provisoire ?? false], [false, false], 'deux photos : refus définitif');
  assert.match((await photosDuReel(article, { lire: async () => ({ images: [] }), credit: async () => 'Image générée par IA', charger: async () => null })).raison, /IA/);
  const bon = { source: 'ia', visuel: { titre: 'Un titre' }, tags: { ton: 'normal' } };
  const r = await construireReel(article, bon, { photos: async () => ({ ok: false, raison: 'article illisible pour l’instant', provisoire: true }) });
  assert.deepEqual([r.provisoire, Boolean(r.plan)], [true, false]);
});

test('pas de Reel : dossier de secours, sujet sensible, ton grave', () => {
  const bon = { source: 'ia', visuel: { titre: 'Un titre' }, tags: { ton: 'normal' } };
  assert.equal(refusDossier(bon), null);
  assert.match(refusDossier({ ...bon, source: 'secours' }), /secours/);
  assert.match(refusDossier({ ...bon, sensible: true }), /sensible/);
  assert.match(refusDossier({ ...bon, tags: { ton: 'grave' } }), /sensible/);
  assert.match(refusDossier({ ...bon, visuel: { titre: ' ' } }), /titre/);
  assert.equal(nomImage('https://site.fr/wp-content/uploads/2026/12/photo-huitres-1024x683.jpg?x=1'), 'photo-huitres');
  assert.equal(nomImage('https://site.fr/u/photo-huitres-scaled.jpg'), 'photo-huitres');
  assert.equal(lieuDuReel({ rubrique: 'Insolite', commune: 'Arcachon' }), 'Arcachon');
});

const source = 'À Arcachon, 5 déchetteries reprennent les coquilles d’huîtres autour du Bassin.\nEnviron 90 % sont recyclées. Le dépôt est gratuit depuis 2024.';
const reponse = () => ({
  ambiance: 'calme',
  photos: [2, 1],
  infos: [
    { gros: '5 déchetteries', texte: 'reprennent les coquilles autour du Bassin' },
    { gros: '90 %', texte: 'des coquilles déposées sont recyclées' },
    { gros: 'Gratuit', texte: 'le dépôt ne coûte rien aux habitants' },
  ],
  miniature: { photo: 2, accroche: 'Ne jetez plus vos coquilles', surlignage: 'coquilles', suite: 'Elles se recyclent à Arcachon' },
});
const cadreControle = { source, nCorps: 2, titre: 'Les coquilles d’huîtres ne se jettent plus', plansMax: 5 };

test('textes du Reel : une bonne réponse passe, mise en forme française', () => {
  const r = mettreEnForme({ ...reponse(), infos: reponse().infos.map((f) => ({ ...f, texte: `${f.texte}.` })) });
  assert.deepEqual(controler(r, cadreControle), []);
  assert.ok(r.infos.every((f) => !f.texte.endsWith('.')), 'pas de point final');
  assert.match(r.infos[1].gros, /^90\s%$/u);
  assert.equal(empreinte({ a: 1 }).length, 12);
  assert.notEqual(empreinte({ a: 1 }), empreinte({ a: 2 }));
});

test('textes du Reel : ce que les contrôles refusent', () => {
  const avec = (f) => { const r = reponse(); f(r); return controler(mettreEnForme(r), cadreControle).join(' | '); };
  assert.match(avec((r) => { r.photos = [1]; }), /2 photos du corps attendues/);
  assert.match(avec((r) => { r.photos = [1, 1]; }), /numéros distincts/);
  assert.match(avec((r) => { r.photos = [0, 1]; }), /numéros distincts/, 'la photo d’en-tête ouvre déjà la vidéo');
  assert.match(avec((r) => { r.infos.pop(); }), /exactement 3/);
  assert.match(avec((r) => { r.infos[0].gros = 'Cinq déchetteries du Bassin'; }), new RegExp(`${LIMITES.gros} caractères`));
  assert.match(avec((r) => { r.infos[1].texte = '90 % des coquilles sont recyclées'; }), /répète « 90\s% »/u, 'le chiffre affiché en gros n’est pas redit');
  assert.match(avec((r) => { r.infos[2].texte = 'le dépôt est gratuit pour tous'; }), /répète « Gratuit »/);
  assert.match(avec((r) => { r.infos[1].gros = '95 %'; }), /chiffre absent de l’article : 95/);
  assert.match(avec((r) => { r.infos[2].texte = 'une idée venue de Bretagne cet hiver'; }), /nom propre absent de l’article : Bretagne/);
  assert.match(avec((r) => { r.infos[2].texte = 'le dépôt ne coûte rien à Arcachôn'; }), /écrit autrement que dans l’article \(accents\) : Arcachôn/);
  assert.match(avec((r) => { r.miniature.surlignage = 'huîtres'; }), /copié exactement/);
  assert.match(avec((r) => { r.miniature.accroche = 'Que faire de vos coquilles ?'; }), /ni question/);
  assert.match(avec((r) => { r.miniature.accroche = 'Ne jetez surtout plus jamais vos coquilles d’huîtres'; }), /accroche de/);
  assert.match(avec((r) => { r.miniature.photo = 3; }), /miniature : la photo 0/);
  assert.match(avec((r) => { r.miniature.suite = '🦪 Elles se recyclent'; }), /ni emoji/);
});

test('miniature : l’accroche tient en une ou deux lignes pleines, mesurées avec la police', () => {
  // accroches validées par la rédaction ou sorties des essais du 14/12 : tailles calculées = tailles du montage, à 2 px près
  const bonnes = [['Jusqu’à 80 000 palombes au filet', '80 000', [115, 104]], ['Le banc d’Arguin s’efface', 's’efface', [106, 148]], ['Ne jetez plus vos coquilles', 'Ne jetez plus', [134, 138]],
    ['Nucléaire : rien avant 2050', 'rien avant 2050', [157, 112]], ['Groland lui a coûté ses panneaux', 'ses panneaux', [95, 126]]];
  for (const [a, s, tailles] of bonnes) {
    assert.ok(deuxLignes(a, s), `${a} : acceptée, marge de prudence comprise`);
    // sans marge : le calcul rend les tailles du montage
    const r = deuxLignes(a, s, { marge: 0, ecart: REGLES.ECART });
    assert.equal(r.lignes.length, 2);
    for (const [i, t] of tailles.entries()) assert.ok(Math.abs(r.tailles[i] - t) <= 2, `${a} : ligne ${i + 1} à ${r.tailles[i]} px, attendu ${t}`);
    assert.ok(Math.max(...r.tailles) <= REGLES.ECART * Math.min(...r.tailles) + 1, 'aucune ligne plus de 1,4 fois l’autre');
  }
  assert.deepEqual(deuxLignes('Interdit', 'Interdit').lignes, ['Interdit'], 'un mot seul : une ligne');
  // celles que le montage aurait mises sur trois lignes, ou en trop petit
  assert.equal(deuxLignes('Près de 1000 logements menacés', '1000 logements'), null, 'un mot seul puis une ligne trop longue');
  assert.equal(deuxLignes('Tombé de 30 mètres sans blessure', '30 mètres'), null, 'deux lignes trop inégales');
  assert.equal(deuxLignes('Une arme anti-drones née à Angoulême', 'anti-drones'), null, 'trop longue : sous le corps lisible');
  assert.equal(deuxLignes('Ne jetez plus vos coquilles d’huîtres', 'coquilles d’huîtres'), null, 'première ligne finie par « vos »');
  assert.ok(largeur('mmm') > 2 * largeur('iii'), 'largeurs réelles des lettres, pas un nombre de caractères');
  const r = reponse();
  r.miniature = { ...r.miniature, accroche: 'Près de 1000 coquilles jetées', surlignage: '1000 coquilles' };
  assert.match(controler(mettreEnForme(r), { ...cadreControle, source: `${source} Près de 1000 coquilles jetées.` }).join(' | '), /ne tient pas en très gros sur deux lignes/);
});

test('minutage : 5 plans et 25 s au plus, une photo sans info n’a pas de plan', () => {
  const infos = [{ gros: '5 déchetteries', texte: 'reprennent les coquilles autour du Bassin' }, { gros: '90 %', texte: 'des coquilles déposées sont recyclées' }, { gros: 'Gratuit', texte: 'le dépôt ne coûte rien aux habitants' }];
  const titre = 'Les coquilles d’huîtres ne se jettent plus à la poubelle sur le Bassin';
  const plein = minutage({ titre, infos, photos: [{}, {}, {}, {}, {}, {}] });
  assert.equal(plein.plans.length, 5);
  assert.ok(plein.duree <= 25 && plein.duree >= 20, `${plein.duree} s`);
  assert.deepEqual(plein.plans.map((p) => p.texte.type), ['titre', 'fait', 'fait', 'fait', 'recap']);
  assert.deepEqual(plein.plans.map((p) => p.photo), [0, 1, 2, 3, 0], 'la dernière image reprend la photo d’en-tête, floutée');
  const trois = minutage({ titre, infos, photos: [{}, {}, {}] });
  assert.equal(trois.plans.length, 4, '3 photos : titre, 2 infos, récapitulatif');
  assert.ok(trois.duree <= 25);
  // des textes très longs : les plans se resserrent, la durée tient
  const long = minutage({ titre: titre.repeat(3), infos: infos.map((f) => ({ ...f, texte: f.texte.repeat(4) })), photos: [{}, {}, {}, {}] });
  assert.ok(long.duree <= 25.05, `${long.duree} s`);
  assert.ok(long.plans.every((p, i) => i === 0 || p.debut === long.plans[i - 1].fin), 'plans bout à bout');
});

test('miniature : le sujet entier dans le cadre, l’accroche découpée autour du surlignage', () => {
  const photo = { width: 2400, height: 1600 };
  for (const boite of [[0.1, 0.2, 0.5, 0.9], [0.55, 0.05, 0.95, 0.6], [0.4, 0.4, 0.6, 0.6], null]) {
    const z = cadre(photo, boite);
    assert.ok(z.left >= 0 && z.top >= 0 && z.left + z.width <= photo.width && z.top + z.height <= photo.height, 'dans la photo');
    assert.ok(Math.abs(z.width / z.height - 1080 / 1260) < 0.02, 'au format de la miniature');
    if (boite && (boite[2] - boite[0]) * photo.width <= z.width) {
      assert.ok(z.left <= boite[0] * photo.width + 1 && z.left + z.width >= boite[2] * photo.width - 1, 'sujet entier en largeur');
    }
  }
  assert.deepEqual(jetons('Ne jetez plus vos coquilles d’huîtres', 'coquilles d’huîtres'), [{ t: 'Ne' }, { t: 'jetez' }, { t: 'plus' }, { t: 'vos' }, { t: 'coquilles d’huîtres', mark: true }]);
});

test('musique : seulement un morceau validé par la rédaction, jamais un des derniers pris', async () => {
  // la liste validée : identifiants de Meta, sans doublon ; le reste est ignoré
  const liste = lireApprouvees({ approuvees: [{ id: '11', titre: 'A', artiste: 'X' }, '12', 13, { id: '11' }, { titre: 'sans id' }, 'abc', null] });
  assert.deepEqual(liste.map((m) => m.id), ['11', '12', '13']);
  assert.deepEqual(liste[0], { id: '11', titre: 'A', artiste: 'X' });
  assert.deepEqual([lireApprouvees({}), lireApprouvees(null), lireApprouvees({ approuvees: 'tout' })], [[], [], []]);
  assert.deepEqual([musiqueApprouvee('12', liste), musiqueApprouvee(12, liste), musiqueApprouvee('99', liste), musiqueApprouvee(undefined, liste)], [true, true, false, false]);
  // jamais un des derniers pris, mais il reste toujours un morceau : le plus ancien des derniers revient
  assert.deepEqual(aPrendre(liste, ['12']).map((m) => m.id), ['11', '13']);
  assert.deepEqual(aPrendre(liste, ['12', '99', '11', '13']).map((m) => m.id), ['13'], 'un morceau hors liste ne compte pas');
  assert.deepEqual(aPrendre([liste[0]], ['11']).map((m) => m.id), ['11'], 'un seul morceau validé : il revient');
  assert.deepEqual(aPrendre([], ['11']), []);
  const history = [reelPublie('a', now - 3 * H, { reel: { musique: { id: '9' } } }), reelPublie('b', now - H, { reel: { musique: { id: '8' } } }), { channel: 'instagram', at: new Date(now).toISOString() }];
  assert.deepEqual(musiquesRecentes(history), ['8', '9']);
  const demandes = [];
  const graph = {
    musiques: async () => { throw new Error('aucune recherche : la liste suffit'); },
    musique: async (id) => { demandes.push(id); return { title: `Titre ${id}`, display_artist: 'Artiste', duration_in_ms: id === '13' ? 20_000 : 90_000, download_url: id === '12' ? null : `https://exemple.test/${id}` }; },
  };
  const telecharger = async () => Buffer.alloc(60_000);
  const m = await choisirMusique({ graph, duree: 22, prises: ['12'], approuvees: liste, telecharger, hasard: () => 0.5, log: muet });
  assert.deepEqual({ id: m.id, titre: m.titre, artiste: m.artiste }, { id: '11', titre: 'Titre 11', artiste: 'Artiste' });
  assert.equal(m.download_url, undefined, 'l’adresse de téléchargement ne sort pas');
  assert.ok(!demandes.includes('12'), 'le dernier morceau pris n’est pas redemandé');
  // trop court, plus proposé par Meta, panne, liste vide : pas de musique, donc pas de Reel
  assert.equal(await choisirMusique({ graph, duree: 22, prises: ['11'], approuvees: liste.slice(0, 2), telecharger, log: muet }), null, 'reste le 12, que Meta ne propose plus');
  assert.equal(await choisirMusique({ graph, duree: 22, approuvees: [liste[2]], telecharger, log: muet }), null, 'trop court pour la vidéo');
  assert.equal(await choisirMusique({ graph: { musique: async () => { throw new Error('code 10'); } }, duree: 22, approuvees: liste, telecharger, log: muet }), null);
  assert.equal(await choisirMusique({ graph, duree: 22, approuvees: [], telecharger, log: muet }), null);
});

// faux Meta : createReel / waitFinished / publish selon un scénario
const meta = (scenario = {}) => {
  const vu = { crees: [], publies: [] };
  return {
    vu,
    createReel: async (videoUrl, caption, options) => { vu.crees.push(options); const e = scenario.creer?.(options, vu.crees.length); if (e) throw e; return `c${vu.crees.length}`; },
    waitFinished: async (id) => { const e = scenario.attendre?.(id); if (e) throw e; },
    publish: async (id) => { vu.publies.push(id); const e = scenario.publier?.(id); if (e) throw e; return `m-${id}`; },
    etatConteneur: async () => scenario.etat ?? 'FINISHED',
    derniersPosts: async () => scenario.posts ?? [],
  };
};
const refus = (code, sous) => new GraphError({ code, error_subcode: sous, message: 'refus' }, 400);
const envoi = { videoUrl: 'https://site.fr/social/x-reel.mp4', coverUrl: 'https://site.fr/social/x-reel.jpg', caption: 'Légende', userTags: [{ username: 'fest' }, { username: 'ville' }], collaborators: ['fest', 'ville', 'a', 'b'], locationId: '42' };
const sans = { log: muet, attente: { interval: 0, tries: 1 }, doute: [0, 0] };

test('publier un Reel : miniature, tags, lieu et 3 invitations au plus', async () => {
  const g = meta();
  const r = await publierReel(g, envoi, sans);
  assert.equal(r.mediaId, 'm-c1');
  assert.equal(r.collaborateurs.length, REEL_INVITES_MAX);
  assert.deepEqual(r.poses, ['fest', 'ville']);
  assert.deepEqual({ cover: g.vu.crees[0].coverUrl, lieu: g.vu.crees[0].locationId }, { cover: envoi.coverUrl, lieu: '42' });
});

test('publier un Reel : refusé avec les invitations, il repart allégé ; refusé partout, le carrousel partira', async () => {
  const g = meta({ creer: (o) => (o.collaborators.length ? refus(100, 2207035) : null) });
  const r = await publierReel(g, envoi, sans);
  assert.deepEqual({ id: r.mediaId, invites: r.collaborateurs, poses: r.poses }, { id: 'm-c2', invites: [], poses: ['fest', 'ville'] });
  const tout = meta({ creer: () => refus(100, 2207026) });
  assert.equal(await publierReel(tout, envoi, sans), null);
  assert.equal(tout.vu.crees.length, 4, 'complet, sans invitations, sans lieu, sans tags');
  assert.equal(tout.vu.publies.length, 0);
});

test('publier un Reel : jamais deux fois, et une limite de Meta remonte', async () => {
  // vidéo pas prête ou en erreur chez Meta : on n'en crée pas d'autres, le carrousel part sans attendre
  for (const message of ['Conteneur c1 pas FINISHED après 1 essais', 'Conteneur c1 : ERROR', 'Conteneur c1 : EXPIRED']) {
    const lent = meta({ attendre: () => new Error(message) });
    assert.equal(await publierReel(lent, envoi, sans), null, message);
    assert.equal(lent.vu.crees.length, 1, message);
  }
  // panne de Meta à la création : rien n'est créé, pas d'autre essai
  const panne = meta({ creer: () => refus(2) });
  assert.equal(await publierReel(panne, envoi, sans), null);
  assert.equal(panne.vu.crees.length, 1);
  // réponse douteuse à la publication (code 1 ou 2, 5xx) : le Reel est peut-être sorti, on ne publie rien d'autre
  for (const e of [refus(1), refus(2), new GraphError({ code: 100, error_subcode: 33, message: 'x' }, 503)]) {
    const douteux = meta({ publier: () => e });
    await assert.rejects(publierReel(douteux, envoi, sans));
    assert.equal(douteux.vu.publies.length, 1, 'une seule tentative de publication');
  }
  // erreur douteuse, mais le conteneur dit « publié » : c'est ce Reel qui est noté, rien d'autre ne part
  const frais = [{ id: 'photo', media_product_type: 'FEED', timestamp: new Date().toISOString() }, { id: 'reel-sorti', media_product_type: 'REELS', timestamp: new Date().toISOString() }];
  const sortiQuandMeme = meta({ publier: () => refus(2), etat: 'PUBLISHED', posts: frais });
  assert.equal((await publierReel(sortiQuandMeme, envoi, sans)).mediaId, 'reel-sorti');
  assert.equal(sortiQuandMeme.vu.publies.length, 1);
  // publié mais introuvable (seul un vieux Reel dans la liste) : bloqué, pas de carrousel par-dessus
  const vieux = meta({ publier: () => refus(2), etat: 'PUBLISHED', posts: [{ id: 'hier', media_product_type: 'REELS', timestamp: new Date(Date.now() - 864e5).toISOString() }] });
  await assert.rejects(publierReel(vieux, envoi, sans), (e) => e.reelIntrouvable === true && /introuvable/.test(e.message));
  // limite du compte : remonte telle quelle, sans rien vérifier
  const limite = meta({ publier: () => Object.assign(refus(4), { restriction: true }), etat: 'PUBLISHED', posts: frais });
  await assert.rejects(publierReel(limite, envoi, sans), (e) => e.code === 4);
  // refus net à la publication (invitation refusée) : nouvel essai allégé
  const net = meta({ publier: (id) => (id === 'c1' ? refus(100, 2207035) : null) });
  assert.equal((await publierReel(net, envoi, sans)).mediaId, 'm-c2');
  // compte limité : c'est l'affaire du passage (pause du réseau), pas un repli
  await assert.rejects(publierReel(meta({ creer: () => refus(368) }), envoi, sans), /code 368/);
  await assert.rejects(publierReel(meta({ publier: () => refus(4) }), envoi, sans), /code 4/);
  // coupure réseau au moment de publier : on ne sait pas si le Reel est sorti, donc ni autre essai ni carrousel
  const coupe = meta({ publier: () => new TypeError('fetch failed') });
  await assert.rejects(publierReel(coupe, envoi, sans), /fetch failed/);
  assert.equal(coupe.vu.publies.length, 1);
  // média pas publiable (9007) : le carrousel partira
  assert.equal(await publierReel(meta({ publier: () => refus(9007) }), envoi, sans), null);
  // trop long : on arrête
  let t = 0;
  assert.equal(await publierReel(meta({ creer: () => refus(100, 1) }), envoi, { ...sans, limiteMs: 10, maintenant: () => (t += 20) }), null);
});

test('message Telegram : 30 min après un Reel, une seule fois, jamais la nuit, jamais pour un carrousel', async () => {
  const at = Date.parse('2026-12-15T11:30:00Z'); // 12 h 30 à Paris
  const reel = reelPublie('g1', at, { reel: { aMentionner: ['fest', 'ville', 'a', 'b', 'c', 'd', 'e'] } });
  const carrousel = { guid: 'c1', channel: 'instagram', at: new Date(at + 5 * MIN).toISOString(), titre: 'Carrousel', lienPost: 'https://www.instagram.com/p/c1/' };
  assert.equal(reelAEnvoyer({ history: [reel], now: at + 20 * MIN }), null, 'trop tôt');
  assert.equal(reelAEnvoyer({ history: [reel], now: at + REEL_DELAI * MIN }).guid, 'g1');
  assert.equal(reelAEnvoyer({ history: [reel, carrousel], now: at + 40 * MIN }).guid, 'g1', 'un carrousel publié après ne l’efface pas');
  assert.equal(reelAEnvoyer({ history: [carrousel], now: at + 40 * MIN }), null, 'jamais pour un carrousel');
  assert.equal(reelAEnvoyer({ history: [reel], now: at + 13 * H }), null, 'trop tard');
  assert.equal(reelAEnvoyer({ history: [{ ...reel, supprime: true }], now: at + 40 * MIN }), null);
  assert.equal(reelAEnvoyer({ history: [reel], envoyes: { [cleReel('g1')]: 'x' }, now: at + 40 * MIN }), null);
  assert.equal(prochaineEcheanceReel({ history: [reel], now: at + 10 * MIN }), at + 30 * MIN);
  assert.equal(prochaineEcheanceReel({ history: [reel], now: at + 40 * MIN }), null);
  // les messages des carrousels ne regardent pas les Reels
  assert.ok(aEnvoyer({ history: [carrousel, reelPublie('g2', at + 10 * MIN)], now: at + 35 * MIN }).every((x) => x.carrousel.guid === 'c1'));

  reinitialiser();
  const partis = [];
  const envoyer = async (m, o) => partis.push({ ...m, o });
  assert.equal(await partagerReel({ history: [reel], now: at + 40 * MIN, envoyer, log: muet, actif: false }), false, 'réglage coupé');
  assert.equal(await partagerReel({ history: [{ ...reel, lienPost: null }], now: at + 40 * MIN, envoyer, log: muet, actif: true }), false, 'sans lien : on attend');
  assert.equal(await partagerReel({ history: [reel], now: at + 40 * MIN, envoyer, log: muet, actif: true }), true);
  assert.equal(await partagerReel({ history: [reel], now: at + 60 * MIN, envoyer, log: muet, actif: true }), false, 'pas de doublon');
  assert.equal(partis.length, 1);
  assert.equal(partis[0].o.type, 'reel-story');
  assert.match(partis[0].text, /Reel à partager en story/);
  const boutons = JSON.parse(partis[0].reply_markup).inline_keyboard.flat();
  assert.equal(boutons[0].url, 'https://www.instagram.com/reel/g1/');
  assert.equal(boutons.filter((b) => b.copy_text).length, COMPTES_REEL_MAX);
  assert.ok((await etatDesProblemes()).envoyes[cleReel('g1')]);
  // Reel de 21 h 45 : le message attend le matin (encore valable 12 h)
  reinitialiser();
  const soir = Date.parse('2026-12-15T20:45:00Z');
  const tard = [reelPublie('g3', soir)];
  assert.equal(await partagerReel({ history: tard, now: soir + 30 * MIN, envoyer, log: muet, actif: true }), false, 'la nuit : rien');
  assert.equal(await partagerReel({ history: tard, now: Date.parse('2026-12-16T07:20:00Z'), envoyer, log: muet, actif: true }), true, '8 h 20 : il part');
  // sans comptes : le message reste valable
  assert.match(partageReel({ titre: 'T', lienPost: 'https://www.instagram.com/reel/x/' }).text, /Ajouter à la story/);
});

test('fin de passage : le message du Reel dû avant la limite est attendu puis envoyé', async () => {
  reinitialiser();
  const at = Date.parse('2026-12-15T11:25:00Z');
  const reel = reelPublie('g5', at);
  let horloge = at + 20 * MIN;
  const attentes = [];
  const debut = Date.parse('2026-12-15T11:40:00Z'); // limite 11:57, échéance 11:55
  await attendreEtPartagerReel({ history: [reel], debut, log: muet, actif: true, maintenant: () => horloge, attendre: async (ms) => { attentes.push(ms); horloge += ms; }, envoyer: async () => {} });
  assert.equal(attentes.length, 1);
  assert.ok((await etatDesProblemes()).envoyes[cleReel('g5')]);
  reinitialiser();
  horloge = at;
  const rien = [];
  await attendreEtPartagerReel({ history: [reel], debut: Date.parse('2026-12-15T11:20:00Z'), log: muet, actif: true, maintenant: () => horloge, attendre: async (ms) => rien.push(ms), envoyer: async () => {} });
  assert.deepEqual(rien, [], 'échéance après la limite : passage suivant');
});
