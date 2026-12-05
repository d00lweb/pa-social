import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parametres } from '../src/channels/facebook.mjs';
import { fromRoot } from '../src/core/config.mjs';

const config = JSON.parse(readFileSync(fromRoot('config/channels.json'), 'utf8'));
const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));

// 23/09/2026 : les huit premières publications Facebook — visuel habillé, texte reprenant le titre,
// lien en premier commentaire — ont fait 0 réaction et 0 clic. Le format devient une publication
// avec lien : une phrase, puis la carte d'aperçu que Facebook fabrique depuis l'article.

test('Facebook : inactif tant que le jeton de Page manque', () => {
  const fb = config.channels.facebook;
  assert.deepEqual(fb.requiresEnv, ['FB_PAGE_ID', 'FB_TOKEN'], 'le canal reste hors ligne sans identifiants');
  assert.equal(fb.validation, false, 'publication automatique comme les autres réseaux');
});

test('Facebook : deux posts par jour au plus, un le matin, un en fin de journée, jamais la nuit', () => {
  const fb = config.channels.facebook;
  const h = (s) => { const [a, b] = s.split(':').map(Number); return a + b / 60; };
  const [[debutMatin, finMatin], [debutSoir, finSoir]] = fb.creneaux;
  assert.equal(fb.maxPerDay, 2);
  assert.ok(h(finMatin) <= 12 && h(debutSoir) >= 18, 'un créneau le matin, un en fin de journée');
  assert.ok(h(debutSoir) - h(finMatin) >= 3, 'toujours plus de 3 h entre deux posts Facebook');
  assert.equal(fb.quietHours.start, 22);
  assert.equal(fb.quietHours.end, 8);
  assert.ok(h(debutMatin) >= fb.quietHours.end && h(finSoir) <= fb.quietHours.start, 'aucun créneau pendant la nuit');
  // format photo : le lien part en premier commentaire quelques minutes après, jamais dans le même souffle
  const [a, b] = fb.commentDelayMinutes ?? [1, 3];
  assert.ok(a >= 0 && b >= a && b <= 10, 'attente du commentaire : quelques minutes au plus');
});

test('Facebook : le lien part avec le post, et le lieu quand il est connu', () => {
  const pkg = { mode: 'lien', text: 'Une phrase qui donne le fait 🐬', lien: 'https://site.fr/a', lieu: { id: '123', nom: 'Hossegor' } };
  assert.deepEqual(parametres(pkg), { message: pkg.text, link: 'https://site.fr/a', published: 'true', place: '123' });
  assert.equal(parametres({ ...pkg, lieu: null }).place, undefined, 'sans lieu, aucun paramètre de lieu');
});

test('Facebook : une seule phrase courte, un seul emoji', () => {
  assert.equal(ed.limits.facebook, 140, 'l’essentiel reste visible avant « Voir plus »');
  assert.deepEqual(ed.limits.emoji.facebook, [1, 1], 'un emoji, choisi pour le sujet');
  const consigne = readFileSync(fromRoot('prompts/editorial.md'), 'utf8').match(/- `facebook\.texte` :.*/)[0];
  assert.match(consigne, /sans retour à la ligne/);
  // 22/11/2026 : la phrase donne le fait, quel que soit le format (Meta freine celles qui retiennent l’information)
  assert.match(consigne, /donne le fait/);
  assert.match(consigne, /retient l'information/);
  assert.match(consigne, /Question seulement si `questions_autorisees\.facebook` est vrai/, 'la question n’est pas systématique');
  assert.match(consigne, /sans date/, 'aucune date dans le texte');
});

test('Facebook : un retour à la ligne est refusé par les contrôles', async () => {
  const { checkDossier } = await import('../src/brain/guards.mjs');
  const source = 'Pourquoi Bordeaux parle désormais de « matrimoine »\nLe mot matrimoine, plus vieux que patrimoine, resurgit à Bordeaux.\nBordeaux, Culture';
  const dossier = (texte) => ({
    nature: 'evergreen', sensible: false, rubrique: 'Bordeaux',
    visuel: { titre: 'Pourquoi Bordeaux parle désormais de « matrimoine »', surlignage: 'matrimoine', description: 'Plus ancien que patrimoine, le matrimoine revient à Bordeaux, porté par les festivals.', texte_alternatif: 'Bordeaux : pourquoi la ville parle de matrimoine' },
    instagram: { texte: 'Un mot plus vieux que patrimoine refait surface 👀\nÀ Bordeaux, festivals et histoire lui redonnent vie.', hashtags: ['#Bordeaux', '#Matrimoine', '#Histoire'] },
    facebook: { texte },
    bluesky: { texte: 'Plus ancien que « patrimoine », le mot matrimoine resurgit depuis plusieurs années dans la vie culturelle bordelaise 🏛️ Origine et usages.', hashtag: '#Bordeaux' },
    threads: { texte: 'On parle beaucoup de patrimoine. Et si son jumeau oublié revenait ? 🎭 À Bordeaux, les festivals remettent le matrimoine au centre.', sujet: 'Bordeaux' },
    x: { texte: 'Matrimoine : le mot oublié que Bordeaux remet à l’honneur 🎭' },
  });
  const ctx = { ...ed, source, knownNames: ed.knownNames };
  const dUneLigne = 'Le matrimoine, plus vieux que le patrimoine, revient dans les festivals bordelais 🎭';
  assert.ok(!checkDossier(dossier(dUneLigne), ctx).some((p) => p.includes('retour à la ligne')), 'une phrase d’un bloc passe');
  assert.ok(checkDossier(dossier(`${dUneLigne}\nOrigine et usages.`), ctx).some((p) => p.includes('retour à la ligne')), 'deux lignes sont refusées');
});

test('Facebook sans IA : le repli n’est plus le titre, et l’emoji n’est pas posé au hasard', async () => {
  const { fallbackDossier, accroche } = await import('../src/brain/fallback.mjs');
  // 23/09/2026 : « 200 danseurs pour un French Cancan géant sur le Miroir d’Eau 📍 » — le titre,
  // que la carte d’aperçu affiche déjà juste en dessous, avec un emoji passe-partout.
  const article = {
    title: 'À Bordeaux, 200 danseurs pour un French Cancan géant sur le Miroir d’Eau',
    description: 'Le 30 septembre 2026, plus de 200 danseurs tentent un record du monde de French Cancan sur le Miroir d’eau de Bordeaux.',
    categories: ['Bordeaux'], link: 'https://site.fr/a', guid: 'g', date: Date.now(),
  };
  const texte = fallbackDossier(article).facebook.texte;
  assert.notEqual(texte.replace(/\s\p{Extended_Pictographic}$/u, ''), article.title, 'le texte ne redit pas le titre');
  assert.ok([...texte].length <= ed.limits.facebook, `${[...texte].length} caractères`);
  assert.doesNotMatch(texte, /[\r\n]/, 'une seule phrase');
  assert.match(texte, /💃$/, 'emoji du sujet : des danseuses, pas le trophée du record');

  // la phrase retenue est celle qui accroche, pas forcément la première
  const accroche2 = accroche({
    titre: 'Ces dauphins ne sont pas bon signe',
    description: 'Les dauphins émerveillent les promeneurs. Une biologiste marine y voit pourtant un signal d’alerte.',
    emoji: null, max: 140,
  });
  assert.match(accroche2, /pourtant/, 'le renversement l’emporte sur la première phrase');
  assert.doesNotMatch(accroche2, /\p{Extended_Pictographic}/u, 'sans emoji fourni, aucun emoji ajouté');
});

test('Facebook : aucune date dans le texte, et l’emoji colle au sujet', async () => {
  const { sansDate, emojiPour } = await import('../src/brain/fallback.mjs');
  // « Le 30 septembre 2026, plus de 200 danseurs… » ouvre sur l'information la moins engageante
  assert.equal(sansDate('Le 30 septembre 2026, plus de 200 danseurs tentent un record.'), 'Plus de 200 danseurs tentent un record.');
  assert.equal(sansDate('À partir du 3 octobre, le musée ouvre la nuit.'), 'Le musée ouvre la nuit.');
  assert.equal(sansDate('Dès le 4 mai, les navettes reprennent.'), 'Les navettes reprennent.');
  assert.equal(sansDate('Depuis 2019, la fréquentation a doublé.'), 'La fréquentation a doublé.');
  // 03/12/2026 : « …hors du fichier national mi- » publié sur Facebook
  assert.equal(sansDate('L’ADN restait hors du fichier national mi-novembre.'), 'L’ADN restait hors du fichier national.');
  assert.equal(sansDate('Les travaux reprennent début décembre.'), 'Les travaux reprennent.');
  assert.equal(sansDate('Fin d’août, la plage rouvre.'), 'La plage rouvre.');
  assert.equal(sansDate('Une fin heureuse pour les mais de la Garonne.'), 'Une fin heureuse pour les mais de la Garonne.');
  // les nombres qui font l'intérêt restent, et « mai » ne doit pas manger « mais »
  assert.equal(sansDate('Son brunch passe à 29 euros, mais la formule reste la même.'), 'Son brunch passe à 29 euros, mais la formule reste la même.');
  assert.equal(sansDate('Le musée du Louvre ouvre le samedi.'), 'Le musée du Louvre ouvre le samedi.');

  // l'emoji suit le sujet, pas l'événement : des danseuses plutôt qu'un trophée
  assert.equal(emojiPour({ title: 'French Cancan géant', description: '200 danseurs tentent un record du monde' }), '💃');
  assert.equal(emojiPour({ title: 'Ces dauphins ne sont pas bon signe', description: 'une biologiste alerte' }), '🐬');
  assert.equal(emojiPour({ title: 'Le brunch le plus généreux', description: 'à volonté' }), '🥐');
  assert.equal(emojiPour({ title: 'Un sujet sans mot connu', description: 'rien de reconnaissable' }), null, 'aucun emoji plutôt qu’un emoji creux');
});

test('les mêmes règles ailleurs : X aussi affiche une carte, Instagram et Threads non', async () => {
  const { fallbackDossier } = await import('../src/brain/fallback.mjs');
  const article = {
    title: 'À Bordeaux, 200 danseurs pour un French Cancan géant sur le Miroir d’Eau',
    description: 'Le 30 septembre 2026, plus de 200 danseurs tentent un record du monde de French Cancan sur le Miroir d’eau de Bordeaux.',
    categories: ['Bordeaux'], link: 'https://site.fr/a', guid: 'g', date: Date.now(),
  };
  const d = fallbackDossier(article);
  // X publie le lien : sa carte répète le titre, donc le texte part de la description, sans date
  assert.doesNotMatch(d.x.texte, /septembre|2026/, 'X : pas de date, comme Facebook');
  assert.notEqual(d.x.texte.replace(/\s\p{Extended_Pictographic}$/u, ''), article.title);
  // Instagram et Threads n'ont pas de carte : le texte porte seul l'information, date comprise
  assert.match(d.instagram.texte, /septembre/, 'Instagram garde la date : rien d’autre ne la donne');
  assert.match(d.threads.texte, /septembre/);
  // l'emoji du sujet vaut pour tous les réseaux, plus seulement Facebook
  for (const net of ['instagram', 'facebook', 'bluesky', 'threads', 'x']) {
    assert.match(d[net].texte, /💃$/, `${net} : emoji du sujet en fin de texte`);
  }
});

test('Instagram sans IA : la légende garde l’emoji du dossier de secours', async () => {
  const [{ buildCaption }, { fallbackDossier }] = await Promise.all([
    import('../src/channels/instagram.mjs'),
    import('../src/brain/fallback.mjs'),
  ]);
  // 23/09/2026 : le post des lodges du Reynou est parti sans aucun emoji. La légende retombait sur
  // la description brute de l'article dès que le dossier venait des règles, ignorant son texte.
  const article = {
    title: 'Près de Limoges, on dort au milieu des girafes et des loups',
    description: 'À dix minutes de Limoges, les lodges du Parc Zoo du Reynou permettent de dormir face aux girafes ou au cœur de l’enclos des loups.',
    categories: ['Haute-Vienne'], link: 'https://site.fr/a', guid: 'g', date: Date.now(),
  };
  const premiereLigne = buildCaption(fallbackDossier(article), article.description).split('\n')[0];
  assert.match(premiereLigne, /\p{Extended_Pictographic}$/u, 'la légende se ferme sur l’emoji du sujet');
  assert.doesNotMatch(premiereLigne, /\.\s*\p{Extended_Pictographic}$/u, 'jamais de point juste avant l’emoji');
});

test('le texte de secours ne redit jamais le titre, même quand la description le répète', async () => {
  const { accroche } = await import('../src/brain/fallback.mjs');
  // 23/09/2026 : « On dort au milieu des girafes et des loups 📍 » est parti sur Facebook à 18 h —
  // le titre de l'article moins son amorce de lieu, avec un emoji passe-partout. La carte d'aperçu
  // affichait le même titre juste en dessous : la phrase n'apportait rien.
  const motsCommuns = (a, b) => {
    const mots = (s) => new Set(String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter((m) => m.length > 3));
    const t = mots(a);
    return t.size ? [...mots(b)].filter((m) => t.has(m)).length / t.size : 0;
  };
  const titre = 'Près de Limoges, on dort au milieu des girafes et des loups';
  const texte = accroche({
    titre,
    description: 'À dix minutes de Limoges, les lodges du Parc Zoo du Reynou permettent de dormir face aux girafes ou au cœur de l’enclos des loups.',
    emoji: '🐺', max: 140,
  });
  assert.ok(motsCommuns(titre, texte) < 0.6, `trop proche du titre : « ${texte} »`);
  assert.match(texte, /Reynou|lodges/, 'la phrase retenue apporte ce que le titre ne dit pas');

  // description qui ne fait que reformuler le titre : on prend quand même ce qui ajoute le plus
  const pauvre = accroche({
    titre: 'À Dax, le marché de Noël ouvre ses portes',
    description: 'À Dax, le marché de Noël ouvre ses portes. Quarante chalets s’installent sur la place de la Fontaine chaude.',
    emoji: null, max: 140,
  });
  assert.match(pauvre, /chalets/, 'la phrase qui apporte des faits nouveaux l’emporte');
});
