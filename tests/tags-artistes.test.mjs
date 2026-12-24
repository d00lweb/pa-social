import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fiche, artisteDeScene, NOTORIETE_ARTISTE } from '../src/sources/wikidata.mjs';
import { identifier, seDitNonOfficiel, AUDIENCE_BLUESKY_TROUVE } from '../src/brain/identite.mjs';
import { PREUVE } from '../src/brain/decouverte.mjs';

// Le 24/12/2026, le carrousel « Garorock plante 45 arbres » a tagué et invité un compte de fans de
// 5 983 abonnés au lieu de @angele_vl, et mentionné sur Bluesky un fan et un inconnu qui portaient le
// nom de Placebo et de Kneecap. Les fiches d'artistes connus reprennent ce que Wikidata répondait ce
// jour-là (pays, identifiants, nombre de Wikipédia) ; les « Nova » et les comptes Bluesky sont inventés.

const idDe = (prop, ...ids) => ({ [prop]: ids.map((id) => ({ mainsnak: { datavalue: { value: { id } } } })) });
const pays = (...ids) => idDe('P17', ...ids);
const origine = (...ids) => idDe('P495', ...ids);
const nationalite = (...ids) => idDe('P27', ...ids);
const chaine = (prop, valeur) => ({ [prop]: [{ mainsnak: { datavalue: { value: valeur } } }] });
const scene = { ...chaine('P434', 'mbid'), ...chaine('P1902', 'spotify') };
// n Wikipédia, plus deux projets frères qui ne comptent pas
const liens = (n) => ({ commonswiki: {}, frwikiquote: {}, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}wiki`, {}])) });

const WIKIDATA = {
  Q269829: { label: 'placebo', description: 'procédé thérapeutique', claims: {}, liens: 80 },
  Q484839: { label: 'Placebo', description: 'groupe de musique britannique', claims: { ...origine('Q145'), ...scene, ...chaine('P2003', 'placeboworld') }, liens: 56 },
  Q901155: { label: 'Placebo', description: 'album de Placebo', claims: {}, liens: 30 },
  Q3390752: { label: 'Placebo', description: 'groupe belge', claims: { ...origine('Q31'), ...scene }, liens: 1 },
  Q533686: { label: 'Angèle', description: 'prénom féminin', claims: {}, liens: 20 },
  Q45192617: { label: 'Angèle', description: 'auteur-compositeur-interprète et actrice belge', claims: { ...nationalite('Q31'), ...scene, ...chaine('P2003', 'angele_vl'), ...chaine('P2002', 'angele_vl') }, liens: 38 },
  Q123701240: { label: 'Kneecap', description: 'film réalisé par Rich Peppiatt et sorti en 2024', claims: { ...origine('Q27', 'Q145'), ...chaine('P2003', 'kneecapfilm') }, liens: 25 },
  Q65327538: { label: 'Kneecap', description: 'groupe de hip-hop irlandais', claims: { ...origine('Q27', 'Q145'), ...scene, ...chaine('P2003', 'kneecap32') }, liens: 32 },
  Q3349220: { label: 'Odezenne', description: 'groupe de musique alternative français', claims: { ...origine('Q142'), ...scene, ...chaine('P2003', 'odezenne') }, liens: 3 },
  Q900003: { label: 'King Kong', description: 'comédie musicale australienne', claims: { ...origine('Q408'), ...chaine('P2003', 'kingkongliveonstage') }, liens: 12 },
};
// des homonymes inventés, un jeu par cas
const BORDELAIS = { label: 'Nova', description: 'groupe de rock bordelais', claims: { ...pays('Q142'), ...scene, ...chaine('P856', 'https://nova-bordeaux.example') }, liens: 2 };
const NEERLANDAIS = (n) => ({ label: 'Nova', description: 'groupe de rock néerlandais', claims: { ...origine('Q55'), ...scene, ...chaine('P2003', 'nova_nl') }, liens: n });
const PORTUGAISE = (n) => ({ label: 'Nova', description: 'chanteuse portugaise', claims: { ...nationalite('Q45'), ...scene, ...chaine('P2003', 'nova_pt') }, liens: n });
const FRANCAISE = (n) => ({ label: 'Nova', description: 'rappeuse française', claims: { ...nationalite('Q142'), ...scene, ...chaine('P2003', 'nova_fr') }, liens: n });
const FRANCAISE_SANS_COMPTE = { label: 'Nova', description: 'rappeuse française', claims: { ...nationalite('Q142'), ...scene }, liens: 1 };
// un nom de plusieurs mots : les règles communes y gardent la première fiche qui déclare des comptes
const DUPONT = (description, claims, n) => ({ label: 'Jean Dupont', description, claims, liens: n });
const CHANTEUR = (compte, n) => DUPONT('chanteur français', { ...nationalite('Q142'), ...scene, ...chaine('P2003', compte) }, n);
const FOOTBALLEUR = DUPONT('footballeur français', { ...nationalite('Q142'), ...chaine('P2003', 'jd_foot') }, 9);
const ETOILE = { label: 'Nova', description: 'étoile qui devient très brutalement extrêmement brillante', claims: { ...chaine('P1953', 'erreur') }, liens: 70 };

// `panneApres` : après n fiches lues, Wikidata répond 429
async function avecWikidata(fiches, essai, { panneApres = Infinity } = {}) {
  const avant = globalThis.fetch;
  let lues = 0;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.searchParams.get('action') === 'wbsearchentities') {
      const cherche = u.searchParams.get('search')?.toLowerCase();
      return { ok: true, json: async () => ({ search: Object.entries(fiches).filter(([, f]) => f.label.toLowerCase() === cherche).map(([k, f]) => ({ id: k, label: f.label, description: f.description })) }) };
    }
    if (++lues > panneApres) return { ok: false, status: 429, json: async () => ({}) };
    const id = u.searchParams.get('ids');
    const entite = { claims: fiches[id].claims };
    if ((u.searchParams.get('props') ?? '').includes('sitelinks')) entite.sitelinks = liens(fiches[id].liens ?? 0);
    return { ok: true, json: async () => ({ entities: { [id]: entite } }) };
  };
  try { return await essai(); } finally { globalThis.fetch = avant; }
}

// Le cache de `fiche` vit le temps du processus : chaque cas a son propre texte.
const GAROROCK = 'Garorock 2027 plante 45 arbres adultes pour un festival à l’ombre. À Marmande, le site de la Filhole gagne des arbres avant l’été.';
const ARTISTE = { type: 'artiste' };
const abstention = (nom, raison) => ({ id: null, label: nom, description: '', abstention: raison });

test('fiche d’artiste de scène : un identifiant d’artiste, rien d’autre', () => {
  assert.equal(artisteDeScene(chaine('P434', 'x')), true, 'MusicBrainz');
  assert.equal(artisteDeScene(chaine('P2850', 'x')), true, 'Apple Music');
  assert.equal(artisteDeScene({ ...origine('Q145'), ...chaine('P2003', 'x') }), false, 'un film, un album : aucun identifiant d’artiste');
  assert.equal(artisteDeScene({}), false);
  assert.equal(artisteDeScene(undefined), false);
});

test('un artiste connu garde sa fiche, étrangère ou sans mot commun avec l’article', async () => {
  await avecWikidata(WIKIDATA, async () => {
    const placebo = await fiche('Placebo', GAROROCK, ARTISTE);
    assert.equal(placebo?.id, 'Q484839', 'le groupe britannique domine son homonyme belge (56 Wikipédia contre 1)');
    assert.equal(placebo?.insta, 'placeboworld');
    assert.deepEqual(['liens', 'ici'].filter((k) => k in placebo), [], 'les mesures de notoriété ne sortent pas de la recherche');
    assert.equal((await fiche('Angèle', GAROROCK, ARTISTE))?.insta, 'angele_vl', 'nom d’un seul mot, aucun mot commun');
    assert.equal((await fiche('Kneecap', GAROROCK, ARTISTE))?.id, 'Q65327538', 'le groupe ; le film du même nom reste écarté');
    assert.equal((await fiche('Odezenne', GAROROCK, ARTISTE))?.insta, 'odezenne', 'groupe français : trois Wikipédia suffisent');
  });
});

test('sans le type « artiste », rien ne change', async () => {
  await avecWikidata(WIKIDATA, async () => {
    assert.equal(await fiche('Placebo', GAROROCK), null, 'fiche étrangère écartée, nom d’un seul mot sans appui');
    assert.equal(await fiche('Angèle', GAROROCK, { type: 'personne' }), null);
    assert.equal(await fiche('Kneecap', GAROROCK, { type: 'organisation' }), null);
    assert.equal(await fiche('Odezenne', GAROROCK, { type: 'evenement' }), null);
  });
});

test('le type « artiste » ne sauve pas une fiche qui n’est pas celle d’un artiste', async () => {
  await avecWikidata(WIKIDATA, async () => {
    const texte = 'À Bordeaux, l’ancienne halle Soferti devient un hôtel dessiné par l’agence King Kong pour le groupe Cardinal.';
    assert.equal(await fiche('King Kong', texte, ARTISTE), null, 'comédie musicale australienne : toujours écartée, et aucune abstention');
  });
});

test('la fiche que l’article désigne passe avant un homonyme étranger connu', async () => {
  // le groupe d’ici n’a qu’un site ; le néerlandais a un compte et trente Wikipédia
  await avecWikidata({ Q1: BORDELAIS, Q2: NEERLANDAIS(30) }, async () => {
    const f = await fiche('Nova', 'Le Bordelais Nova en concert au Rocher de Palmer.', ARTISTE);
    assert.equal(f?.id, 'Q1');
    assert.equal(f?.insta, null);
  });
});

test('notoriété : dix Wikipédia pour une fiche d’ailleurs, trois pour une fiche d’ici, sinon abstention', async () => {
  const mios = (suite) => `Fête de Noël à Mios : Nova en tête d’affiche ${suite}.`;
  await avecWikidata({ Q2: NEERLANDAIS(NOTORIETE_ARTISTE.ailleurs - 1) }, async () => {
    assert.deepEqual(await fiche('Nova', mios('vendredi'), ARTISTE), abstention('Nova', 'incertaine'), 'un homonyme étranger peu connu ne remplace pas un artiste absent de Wikidata');
  });
  await avecWikidata({ Q2: NEERLANDAIS(NOTORIETE_ARTISTE.ailleurs) }, async () => {
    assert.equal((await fiche('Nova', mios('samedi'), ARTISTE))?.insta, 'nova_nl');
  });
  await avecWikidata({ Q5: FRANCAISE(NOTORIETE_ARTISTE.ici - 1) }, async () => {
    assert.equal((await fiche('Nova', mios('dimanche'), ARTISTE))?.abstention, 'incertaine', 'elle déclare un compte, mais rien ne dit que c’est elle');
  });
  await avecWikidata({ Q5: FRANCAISE(NOTORIETE_ARTISTE.ici) }, async () => {
    assert.equal((await fiche('Nova', mios('lundi'), ARTISTE))?.insta, 'nova_fr');
  });
});

test('plusieurs artistes du même nom, aucun ne s’impose : abstention', async () => {
  await avecWikidata({ Q2: NEERLANDAIS(12), Q3: PORTUGAISE(10) }, async () => {
    assert.deepEqual(await fiche('Nova', `${GAROROCK} (1)`, ARTISTE), abstention('Nova', 'homonymes'));
  });
  // une artiste d’ici porte ce nom : un groupe étranger, même bien plus connu, ne passe pas devant elle
  await avecWikidata({ Q2: NEERLANDAIS(12), Q5: FRANCAISE(5) }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (2)`, ARTISTE))?.abstention, 'homonymes');
  });
  await avecWikidata({ Q2: NEERLANDAIS(12), Q6: FRANCAISE_SANS_COMPTE }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (2 bis)`, ARTISTE))?.abstention, 'homonymes', 'douze Wikipédia contre une');
  });
  // l’inverse : l’artiste d’ici, connue, domine le groupe étranger
  await avecWikidata({ Q2: NEERLANDAIS(2), Q5: FRANCAISE(6) }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (2 ter)`, ARTISTE))?.insta, 'nova_fr');
  });
  // trois fois plus connue que l’autre : elle s’impose
  await avecWikidata({ Q2: NEERLANDAIS(4), Q3: PORTUGAISE(12) }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (3)`, ARTISTE))?.insta, 'nova_pt');
  });
  // une fiche qui porte un identifiant d’artiste par erreur (l’étoile) n’est jamais gardée, et fait douter
  await avecWikidata({ Q4: ETOILE, Q3: PORTUGAISE(12) }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (4)`, ARTISTE))?.abstention, 'homonymes');
  });
  await avecWikidata({ Q4: ETOILE }, async () => {
    assert.equal((await fiche('Nova', `${GAROROCK} (5)`, ARTISTE))?.abstention, 'incertaine', 'ni compte ni site : pas gardée');
  });
});

test('nom de plusieurs mots : la fiche des règles communes ne reste que si aucun autre artiste ne porte ce nom', async () => {
  const soir = (n) => `Soirée cabaret à Marmande, épisode ${n}.`;
  // deux chanteurs, aucun ne domine
  await avecWikidata({ Q1: CHANTEUR('jd_un', 4), Q2: CHANTEUR('jd_deux', 2) }, async () => {
    assert.equal((await fiche('Jean Dupont', soir(1), ARTISTE))?.abstention, 'homonymes');
  });
  // un footballeur lu en premier, un chanteur peu connu : le compte du footballeur n’est pas celui de l’artiste
  await avecWikidata({ Q3: FOOTBALLEUR, Q1: CHANTEUR('jd_un', 1) }, async () => {
    assert.equal((await fiche('Jean Dupont', soir(2), ARTISTE))?.abstention, 'incertaine');
    assert.equal((await fiche('Jean Dupont', soir(2)))?.insta, 'jd_foot', 'sans le type : comme avant');
  });
  // un seul artiste de ce nom, peu connu : gardé, comme avant
  await avecWikidata({ Q1: CHANTEUR('jd_un', 1) }, async () => {
    assert.equal((await fiche('Jean Dupont', soir(3), ARTISTE))?.insta, 'jd_un');
  });
  // aucune fiche d’artiste : la fiche des règles communes, comme avant
  await avecWikidata({ Q3: FOOTBALLEUR }, async () => {
    assert.equal((await fiche('Jean Dupont', soir(4), ARTISTE))?.insta, 'jd_foot');
  });
});

test('Wikidata ne répond pas à tout : abstention pour un artiste, comme avant pour les autres', async () => {
  const jeu = { Q2: NEERLANDAIS(30), Q3: PORTUGAISE(30) };
  // la seconde fiche, un rival, n’est jamais lue
  await avecWikidata(jeu, async () => {
    assert.deepEqual(await fiche('Nova', 'Nova en concert à Marmande samedi.', ARTISTE), abstention('Nova', 'panne'));
  }, { panneApres: 1 });
  await avecWikidata(jeu, async () => {
    assert.equal(await fiche('Nova', 'Nova en concert à Marmande dimanche.'), null, 'sans type : la première, étrangère, est écartée ; la seconde manque');
  }, { panneApres: 1 });
  await avecWikidata(jeu, async () => {
    assert.equal((await fiche('Nova', 'Nova en concert à Marmande lundi.', ARTISTE))?.abstention, 'panne', 'la recherche a répondu, aucune fiche');
  }, { panneApres: 0 });
});

test('le cache distingue deux articles de même longueur', async () => {
  const ici = 'Le Bordelais Nova joue ce soir.';
  const ailleurs = ici.replace('Bordelais', 'Agenaises');
  assert.equal(ici.length, ailleurs.length);
  await avecWikidata({ Q1: BORDELAIS }, async () => {
    assert.equal((await fiche('Nova', ici, ARTISTE))?.id, 'Q1', 'l’article la désigne');
    assert.equal((await fiche('Nova', ailleurs, ARTISTE))?.abstention, 'incertaine', 'un autre article : rien ne la désigne');
  });
});

// ── Ce que la recherche des comptes en fait ──

function faux({ fiches = {}, comptes = {}, bluesky = {}, recherche = {} } = {}) {
  const vus = { fiche: [], decrire: [], chercherBluesky: [] };
  return {
    vus,
    fiche: async (nom, contexte, options) => { vus.fiche.push({ nom, options }); return fiches[nom] ?? null; },
    site: async () => ({ insta: [], x: [], facebook: [], bluesky: [], threads: [] }),
    decrire: async (h) => { vus.decrire.push(h); return comptes[h] ?? null; },
    existe: async () => false,
    profilBluesky: async (h) => bluesky[h] ?? null,
    chercherBluesky: async (q) => { vus.chercherBluesky.push(q); return recherche[q] ?? []; },
    surThreads: async () => false,
  };
}
const profil = (handle, nom, abonnes, description = '') => ({ handle, nom, abonnes, description });
const ig = (handle, nom, abonnes) => ({ handle, nom, abonnes, description: 'Official', site: null });

test('abstention : aucun pseudo deviné, mais ce que l’équipe et l’article déclarent reste pris', async () => {
  const entite = { nom: 'Nova', role: 'acteur', type: 'artiste', seul: false };
  const comptes = { novaofficial: ig('novaofficial', 'Nova', 50000), nova_bdx: ig('nova_bdx', 'NOVA', 900), nova_officiel: ig('nova_officiel', 'Nova', 2400) };
  const bluesky = { 'novaofficial.bsky.social': profil('novaofficial.bsky.social', 'Nova', 5000, 'Musique') };
  for (const raison of ['homonymes', 'incertaine', 'panne']) {
    const outils = faux({ fiches: { Nova: abstention('Nova', raison) }, comptes, bluesky });
    const r = await identifier(entite, { contexte: GAROROCK, outils });
    assert.deepEqual(outils.vus.fiche[0].options, { type: 'artiste' }, 'le type part à la recherche de fiche');
    assert.deepEqual([r.instagram, r.x, r.threads, r.bluesky, r.facebook], [[], [], [], [], []], raison);
    assert.deepEqual(outils.vus.decrire, [], 'aucun pseudo essayé');
  }
  // le compte enseigné par l’équipe
  const enseigne = await identifier(entite, { enseignes: ['nova_bdx'], outils: faux({ fiches: { Nova: abstention('Nova', 'homonymes') }, comptes }) });
  assert.deepEqual(enseigne.instagram.map((c) => [c.handle, c.preuve]), [['nova_bdx', PREUVE.DECLAREE]]);
  // le compte que l’article cite
  const cite = await identifier(entite, { liens: { sites: [], instagram: ['nova_officiel'] }, outils: faux({ fiches: { Nova: abstention('Nova', 'panne') }, comptes }) });
  assert.deepEqual(cite.instagram.map((c) => [c.handle, c.preuve]), [['nova_officiel', PREUVE.DECLAREE]]);
  // sans fiche d’artiste de ce nom (artiste absent de Wikidata), le pseudo bâti sur le nom reste essayé, comme avant
  const sans = await identifier(entite, { outils: faux({ comptes }) });
  assert.deepEqual(sans.instagram.map((c) => c.handle), ['novaofficial']);
});

test('se dit non officiel : jamais le compte de l’entité', () => {
  for (const description of ['Unofficial account that I hope the band will come and claim.', 'Page non officielle du groupe', 'Compte non-officiel', 'Fan page', 'Fanclub France', 'Fans club', 'fan-account', 'Conta não oficial', 'Cuenta no oficial', 'Le compte de fans', 'Parody account', 'Compte parodique', 'Unofficial fan account', 'Nova (unofficial)', 'Compte fan non officiel']) {
    assert.equal(seDitNonOfficiel({ nom: 'Nova', description }), true, description);
  }
  for (const description of ['Compte officiel de la Ville de Bergerac. Infos et actualités.', 'Official account', 'Le fanzine du rock bordelais', 'Infanterie de marine', 'Spectacle de parodie et cabaret', 'Bordeaux, the unofficial wine capital', 'Capitale non officielle du surf', 'Not affiliated with the city council']) {
    assert.equal(seDitNonOfficiel({ nom: 'Nova', description }), false, description);
  }
  assert.equal(seDitNonOfficiel(null), false);
});

test('Bluesky, artiste : compte déclaré non officiel refusé, jamais cherché par son nom, jumeau seulement s’il est suivi', async () => {
  const entite = { nom: 'Nova', role: 'acteur', type: 'artiste', seul: false };
  const base = {
    fiches: { Nova: { id: 'Q3', label: 'Nova', insta: 'nova_pt', bluesky: 'nova-fans.bsky.social' } },
    comptes: { nova_pt: ig('nova_pt', 'NOVA', 812000) },
    recherche: { Nova: [{ handle: 'nova1234.bsky.social', nom: 'Nova', description: 'Musique' }] },
  };
  const avec = (extra) => faux({ ...base, bluesky: {
    'nova-fans.bsky.social': profil('nova-fans.bsky.social', 'Nova', 20071, 'Unofficial Nova account that I hope the band will come and claim.'),
    'nova1234.bsky.social': profil('nova1234.bsky.social', 'Nova', 4000, 'Musique'),
    ...extra,
  } });
  const sans = avec({});
  const r = await identifier(entite, { contexte: GAROROCK, outils: sans });
  assert.deepEqual(r.instagram.map((c) => [c.handle, c.preuve]), [['nova_pt', PREUVE.DECLAREE]], 'le compte déclaré, pas un pseudo deviné');
  assert.deepEqual(r.bluesky, [], 'ni le compte qui se dit non officiel, ni celui que la recherche trouve (4 000 abonnés)');
  assert.deepEqual(sans.vus.chercherBluesky, [], 'la recherche par le nom n’est pas lancée');
  // le jumeau du pseudo Instagram : un fan peut l’avoir pris
  const petit = await identifier(entite, { outils: avec({ 'novapt.bsky.social': profil('novapt.bsky.social', 'Nova', AUDIENCE_BLUESKY_TROUVE - 1, 'Musique') }) });
  assert.deepEqual(petit.bluesky, []);
  const suivi = await identifier(entite, { outils: avec({ 'novapt.bsky.social': profil('novapt.bsky.social', 'Nova', AUDIENCE_BLUESKY_TROUVE, 'Musique') }) });
  assert.deepEqual(suivi.bluesky.map((c) => c.handle), ['novapt.bsky.social']);
});

test('Bluesky, personne : jamais cherchée par son nom', async () => {
  const outils = faux({
    bluesky: { 'jeandupont.bsky.social': profil('jeandupont.bsky.social', 'Jean Dupont', 25000, 'Chef cuisinier à Bordeaux') },
    recherche: { 'Jean Dupont': [{ handle: 'jeandupont.bsky.social', nom: 'Jean Dupont', description: 'Chef cuisinier à Bordeaux' }] },
  });
  assert.deepEqual((await identifier({ nom: 'Jean Dupont', role: 'acteur', type: 'personne' }, { outils })).bluesky, []);
  assert.deepEqual(outils.vus.chercherBluesky, []);
});

test('Bluesky déclaré et officiel : toujours pris, quelle que soit sa taille', async () => {
  const outils = faux({
    fiches: { 'Zoo de La Palmyre': { label: 'Zoo de La Palmyre', bluesky: 'zoolapalmyre.bsky.social' } },
    bluesky: { 'zoolapalmyre.bsky.social': profil('zoolapalmyre.bsky.social', 'Zoo de La Palmyre', 40, 'Compte officiel du zoo') },
  });
  const r = await identifier({ nom: 'Zoo de La Palmyre', role: 'sujet', type: 'lieu' }, { outils });
  assert.deepEqual(r.bluesky.map((c) => [c.handle, c.preuve]), [['zoolapalmyre.bsky.social', PREUVE.DECLAREE]]);
});

test('Bluesky trouvé par le seul nom : une audience minimale, sinon rien', async () => {
  const avec = (abonnes, description) => faux({
    bluesky: { 'kingkong-exemple.bsky.social': profil('kingkong-exemple.bsky.social', 'King Kong', abonnes, description) },
    recherche: { 'King Kong': [{ handle: 'kingkong-exemple.bsky.social', nom: 'King Kong', description }] },
  });
  const agence = { nom: 'King Kong', role: 'acteur', type: 'organisation' };
  // la parodie du 24/12/2026 avait 479 abonnés
  assert.deepEqual((await identifier(agence, { outils: avec(479, 'Le grand Kong, roi de l’île du Crâne') })).bluesky, []);
  assert.deepEqual((await identifier(agence, { outils: avec(AUDIENCE_BLUESKY_TROUVE - 1, 'Agence d’architecture à Bordeaux') })).bluesky, []);
  const suivi = await identifier(agence, { outils: avec(AUDIENCE_BLUESKY_TROUVE, 'Agence d’architecture à Bordeaux') });
  assert.deepEqual(suivi.bluesky.map((c) => [c.handle, c.preuve]), [['kingkong-exemple.bsky.social', PREUVE.TROUVEE]]);
});
