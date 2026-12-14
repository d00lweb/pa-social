import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resoudreComptes, selectionner, parFamille } from '../src/brain/comptes.mjs';
import { identifier, identifierCommune, siteCite, porteLeNom, pseudosBluesky, pseudosDuDomaine, variantesHandle } from '../src/brain/identite.mjs';
import { retenir, referenceDuDomaine, semblFrancais, PREUVE } from '../src/brain/decouverte.mjs';
import { couverture, placerMentions } from '../src/brain/annuaire.mjs';
import { extractHandles, domaine, libelle } from '../src/sources/site.mjs';
import { extraireLiens } from '../src/sources/article.mjs';

// Tous les comptes ci-dessous ont été rencontrés en interrogeant les API le 25/09/2026. Les outils
// sont simulés : ces tests ne touchent ni Instagram, ni Bluesky, ni Wikidata, ni l'état du projet.

const ig = (handle, nom, abonnes, description = 'Compte officiel', site = null) => ({ handle, nom, abonnes, description, site });

function faux({ fiches = {}, sites = {}, comptes = {}, existent = [], bluesky = {}, threads = [], recherche = {}, liens = null, incertains = [] } = {}) {
  const suivi = { incertain: false };
  const appels = { decrire: [], existe: [] };
  const outils = {
    suivi,
    appels,
    fiche: async (nom, contexte, { partiel = false } = {}) => fiches[`${nom}${partiel ? '~' : ''}`] ?? fiches[nom] ?? null,
    site: async (url) => ({ insta: [], x: [], facebook: [], bluesky: [], threads: [], ...(sites[url] ?? {}) }),
    decrire: async (h) => {
      appels.decrire.push(h);
      if (incertains.includes(h)) { suivi.incertain = true; return undefined; }
      return comptes[h] ?? null;
    },
    existe: async (h) => { appels.existe.push(h); return existent.includes(h); },
    profilBluesky: async (h) => bluesky[h] ?? null,
    chercherBluesky: async (q) => recherche[q] ?? [],
    surThreads: async (h) => threads.includes(h),
    liensArticle: async () => liens ?? { sites: [], instagram: [] },
    memoire: {},
    async charger() { return this.memoire; },
    async enregistrer(v) { this.memoire = v; },
  };
  return outils;
}

test('la commune : sa fiche et son site déclarent ses comptes, les formes ne sont qu’un recours', async () => {
  // @villedebergerac manquait : aucune forme « villede{X} ». La fiche Wikidata le déclare.
  const outils = faux({
    fiches: { Bergerac: { label: 'Bergerac', insta: 'villedebergerac', x: 'VilledeBergerac', site: 'http://www.bergerac.fr' } },
    comptes: { villedebergerac: ig('villedebergerac', 'Ville de Bergerac', 19581, 'Compte Insta officiel de la Ville de Bergerac', 'http://www.bergerac.fr/') },
    bluesky: { 'villedebergerac.bsky.social': { handle: 'villedebergerac.bsky.social', nom: 'Ville de Bergerac', description: 'Compte officiel Bluesky de la Ville de Bergerac en Dordogne.', abonnes: 125 } },
    threads: ['villedebergerac'],
  });
  const r = await identifierCommune('Bergerac', { departement: 'Dordogne', outils });
  assert.deepEqual(r.instagram.map((c) => c.handle), ['villedebergerac']);
  assert.equal(r.instagram[0].preuve, PREUVE.DECLAREE);
  assert.deepEqual(r.bluesky.map((c) => c.handle), ['villedebergerac.bsky.social'], 'le jumeau Bluesky, introuvable par la recherche');
  assert.deepEqual(r.threads.map((c) => c.handle), ['villedebergerac']);
  assert.deepEqual(r.x.map((c) => c.handle), ['VilledeBergerac']);
  assert.equal(outils.appels.decrire.length, 1, 'aucune forme essayée : la fiche a suffi');

  // Hossegor : la fiche s'appelle Soorts-Hossegor, et son site déclare @villedesoortshossegor
  const hossegor = faux({
    fiches: { 'Hossegor~': { label: 'Soorts-Hossegor', site: 'https://www.soorts-hossegor.fr/' } },
    sites: { 'https://www.soorts-hossegor.fr/': { insta: ['villedesoortshossegor'] } },
    comptes: { villedesoortshossegor: ig('villedesoortshossegor', 'Soorts-Hossegor', 10155, 'Compte officiel de la ville de Soorts-Hossegor') },
  });
  assert.deepEqual((await identifierCommune('Hossegor', { departement: 'Landes', outils: hossegor })).instagram.map((c) => c.handle), ['villedesoortshossegor']);

  // l'office de tourisme, par les formes, et son nom affiché peut être son pseudo collé
  const tourisme = faux({ comptes: { visitbordeaux: ig('visitbordeaux', 'visitbordeaux', 118223, 'Bienvenue à Bordeaux, destination de charme') } });
  assert.deepEqual((await identifierCommune('Bordeaux', { nature: 'tourisme', outils: tourisme })).instagram.map((c) => c.handle), ['visitbordeaux']);

  // et le piège de La Rochelle reste fermé : un domaine événementiel brésilien, bâti sur la forme « ville{X} »
  const bresil = faux({ comptes: { villelarochelle: ig('villelarochelle', 'VILLE LA ROCHELLE | Locação para Eventos', 92295, 'Uma propriedade familiar no estilo europeu para eventos no interior de São Paulo') } });
  assert.deepEqual((await identifierCommune('La Rochelle', { outils: bresil })).instagram, []);
});

test('une entité : ce qu’elle déclare d’abord, ce qu’on construit ensuite, jamais un inconnu', async () => {
  // L'article cite ultratraildepons.fr : ce site déclare @ultratraildepons_officiel, compte
  // personnel que l'API ne décrit pas. L'essai d'identification confirme qu'il existe.
  const pons = faux({
    liens: { sites: ['https://ultratraildepons.fr/'], instagram: [] },
    sites: { 'https://ultratraildepons.fr/': { insta: ['ultratraildepons_officiel'] } },
    existent: ['ultratraildepons_officiel', 'ultratraildepons'],
  });
  const liens = await pons.liensArticle();
  const r = await identifier({ nom: 'Trail de la ville de Pons', role: 'sujet' }, { liens: { sites: ['https://ultratraildepons.fr/'] }, image: 'https://x/i.jpg', outils: pons });
  assert.equal(siteCite('Ultra Trail de Pons', liens.sites), 'https://ultratraildepons.fr/');
  assert.equal(siteCite('Trail de la ville de Pons', liens.sites), null, 'une adresse qui n’épelle pas le nom ne compte pas');
  assert.deepEqual(r.instagram.map((c) => c.handle), [], 'sans site ni fiche, un compte personnel inconnu n’est pas retenu sur la seule existence d’une forme voisine');
  const juste = await identifier({ nom: 'Ultra Trail de Pons', role: 'sujet' }, { liens, image: 'https://x/i.jpg', outils: pons });
  assert.deepEqual(juste.instagram.map((c) => c.handle), ['ultratraildepons_officiel'], 'déclaré par son site : un seul compte, plus de doute');

  // le nom porté par le domaine du site officiel : bdangouleme.com → @bdangouleme
  const bd = faux({
    fiches: { 'Festival international de la bande dessinée d’Angoulême': { label: 'Festival international de la bande dessinée d’Angoulême', site: 'https://www.bdangouleme.com' } },
    comptes: { bdangouleme: ig('bdangouleme', 'Festival de la BD d’Angoulême', 78801, '') },
  });
  const festival = await identifier({ nom: 'Festival international de la bande dessinée d’Angoulême', role: 'sujet' }, { outils: bd });
  assert.deepEqual(festival.instagram.map((c) => c.handle), ['bdangouleme'], 'biographie vide, mais deux mots propres en commun avec le nom');

  // le même raisonnement ne doit pas taguer un inconnu : @hermione n'a qu'un mot en commun
  const hermione = faux({
    fiches: { 'Hermione Voyage': { label: 'Hermione Voyage', site: 'https://hermione.com' } },
    comptes: { hermione: ig('hermione', 'Hermione', 5000, 'Photographe') },
  });
  assert.deepEqual((await identifier({ nom: 'Hermione Voyage', role: 'sujet' }, { outils: hermione })).instagram, []);

  // un compte des tables qui porte le nom : « TER Nouvelle-Aquitaine » est @sncf.ter.nouvelle.aquitaine,
  // et le compte personnel @ternouvelleaquitaine, dont on ignore qui le tient, n'est même pas essayé
  const ter = faux({ comptes: { 'sncf.ter.nouvelle.aquitaine': ig('sncf.ter.nouvelle.aquitaine', 'TER Nouvelle-Aquitaine', 8431) }, existent: ['ternouvelleaquitaine'] });
  const train = await identifier({ nom: 'TER Nouvelle-Aquitaine', role: 'sujet' }, { image: 'https://x/i.jpg', outils: ter });
  assert.deepEqual(train.instagram.map((c) => c.handle), ['sncf.ter.nouvelle.aquitaine']);
  assert.deepEqual(ter.appels.existe, [], 'aucun essai d’identification quand un compte vérifié répond');

  // Miroir d'eau : un homonyme décrit puis écarté (43 abonnés) ne revient pas par l'essai d'identification
  const miroir = faux({ comptes: { miroirdeau: ig('miroirdeau', 'Miroir d’eau', 43) }, existent: ['miroirdeau', 'miroir_d_eau'] });
  const eau = await identifier({ nom: 'Miroir d’eau', role: 'sujet' }, { image: 'https://x/i.jpg', outils: miroir });
  assert.ok(!eau.instagram.some((c) => c.handle === 'miroirdeau'));
});

test('le jugement se règle sur la preuve : ce que l’entité déclare n’est pas redemandé', () => {
  const petit = { handle: 'lartducognac', nom: 'L’art du Cognac', description: '📍Vignoble de Cognac', abonnes: 422 };
  assert.match(retenir(petit, { domaine: 'cognac', reseau: 'instagram' }).motif, /422 abonnés/);
  assert.deepEqual(retenir(petit, { domaine: 'cognac', reseau: 'instagram', preuve: PREUVE.DECLAREE }), { garde: true, motif: null });
  // jamais, même déclaré : le contenu pour adultes et les domaines nationaux étrangers
  assert.equal(retenir({ handle: 'x.de', nom: 'X', description: 'y', abonnes: 1e6 }, { preuve: PREUVE.DECLAREE }).garde, false);

  // une référence nationale se nomme par son domaine
  assert.ok(referenceDuDomaine('santé', { nom: 'Santé publique France' }));
  assert.ok(referenceDuDomaine('randonnée', { nom: 'Fédération française de la randonnée pédestre' }));
  assert.ok(referenceDuDomaine('livre', { nom: 'CNL - Centre national du livre' }));
  assert.ok(!referenceDuDomaine('santé', { nom: 'Espace Santé Trans' }), 'hors sujet sous la fermeture d’une maternité');
  assert.ok(!referenceDuDomaine('santé', { nom: 'Winslow Santé Publique' }));
  assert.ok(!referenceDuDomaine('culture', { nom: 'JV - Culture Jeu Vidéo' }));

  // la langue : compter, pas seulement repérer. « há mentes livres » passait grâce à un seul « de ».
  assert.equal(semblFrancais('A revolução é fruto de um povo oprimido. mensagens'), false);
  assert.equal(semblFrancais('Revue bilingue spécialisée en #HistoireDuLivre | Open access bilingual journal specializing in #BookHistory'), false);
  // l'ancrage local tolère l'anglais des écoles de surf, jamais le portugais
  assert.equal(semblFrancais('Club & Surf School since 1994 Surf Lessons', { local: true }), true);
  assert.equal(semblFrancais('Club & Surf School since 1994 Surf Lessons'), false);
  assert.equal(semblFrancais('Uma propriedade familiar para eventos', { local: true }), false);
});

test('pseudos, adresses et noms : les rapprochements qui prouvent', () => {
  assert.equal(couverture('ultratraildepons', 'Ultra Trail de Pons'), 1);
  assert.ok(couverture('transports.nouvelle-aquitaine', 'TER Nouvelle-Aquitaine') < 0.8);
  assert.ok(porteLeNom('moulinrougeofficiel', 'Moulin Rouge'));
  assert.ok(!porteLeNom('en_nouvelle_aquitaine', 'TER Nouvelle-Aquitaine'), 'sans « TER », c’est la marque touristique de la région');
  assert.ok(!porteLeNom('vinsdebordeaux', 'Bordeaux'));
  assert.deepEqual(pseudosDuDomaine('http://huitres-arcachon-capferret.fr/'), ['huitresarcachoncapferret', 'huitres_arcachon_capferret', 'huitres.arcachon.capferret']);
  assert.deepEqual(pseudosBluesky('ville_pau'), ['villepau.bsky.social', 'ville-pau.bsky.social'], 'Bluesky n’admet ni « _ » ni « . »');
  assert.ok(pseudosBluesky('ripitup.fr').includes('ripitup.fr'), 'un pseudo en forme de domaine est essayé tel quel');
  assert.ok(variantesHandle('Opéra National de Bordeaux').includes('operadebordeaux'), 'les adjectifs d’institution tombent souvent du pseudo');
  assert.equal(domaine('http://www.bergerac.fr/'), 'bergerac.fr');
  assert.equal(domaine('https://linktr.ee/les_landes'), null, 'une plateforme ne prouve rien');
  assert.equal(libelle('https://fab.festivalbordeaux.com/spectacle/'), 'fab.festivalbordeaux');
  assert.deepEqual(parFamille([
    { handle: 'fneidf.bsky.social', abonnes: 878 }, { handle: 'fne.asso.fr', abonnes: 5048 }, { handle: 'fne85.bsky.social', abonnes: 491 }, { handle: 'frbiodiv.bsky.social', abonnes: 2392 },
  ]).map((c) => c.handle), ['fne.asso.fr', 'frbiodiv.bsky.social'], 'une organisation, une mention');
});

test('les liens : sites et comptes lus sans se tromper d’adresse', () => {
  // « festivalbordeaux.com/xmlrpc » se lisait « x.com/xmlrpc » : onze comptes X imaginaires
  const h = extractHandles('<a href="https://fab.festivalbordeaux.com/xmlrpc.php">a</a> <a href="https://x.com/fabfestivalbdx">b</a> <a href="https://www.instagram.com/FabFestivalBdx/">c</a> <a href="https://bsky.app/profile/villedebordeaux.bsky.social">d</a> <a href="https://www.threads.com/@villedebordeaux">e</a>');
  assert.deepEqual(h.x, ['fabfestivalbdx']);
  assert.deepEqual(h.insta, ['fabfestivalbdx'], 'la casse d’un pseudo Instagram ne compte pas');
  assert.deepEqual(h.bluesky, ['villedebordeaux.bsky.social']);
  assert.deepEqual(h.threads, ['villedebordeaux']);

  // l'article : les sources citées, sans les comptes du média ni les liens de partage
  const page = `<header><a href="https://www.instagram.com/lovaquitaine/">nous</a></header><article>
    <a href="https://ultratraildepons.fr/">site</a> <a href="https://www.facebook.com/sharer/sharer.php?u=x">partager</a>
    <a href="https://www.instagram.com/lovaquitaine/">nous</a> <a href="https://passion-aquitaine.ouest-france.fr/autre">autre</a>
  </article><footer><a href="https://www.instagram.com/lovaquitaine/">nous</a></footer>`;
  assert.deepEqual(extraireLiens(page), { sites: ['https://ultratraildepons.fr/'], instagram: [] });
});

test('la sélection, doctrine de Rem (03/12/2026) : tous les concernés, rien sur un drame', () => {
  const c = (handle, echelon, extra = {}) => ({ handle, echelon, thematique: echelon !== 'sujet', role: echelon === 'sujet' ? 'sujet' : echelon, ...extra });
  const theme = (handle, echelon = 'domaine', extra = {}) => c(handle, echelon, { role: 'theme', nom: 'vivier', ...extra });
  const echelons = ({ sujet = [], commune = [], domaine = [], territoire = [] } = {}) => {
    const pour = (v) => ({ instagram: v, threads: v, bluesky: v, x: v });
    return { sujet: pour([sujet]), commune: pour([commune]), domaine: pour([domaine]), territoire: pour([territoire]) };
  };
  const maintenant = Date.parse('2026-12-03T12:00:00Z');
  const sel = (e, opts = {}, reseau = 'instagram') => selectionner(e, { maintenant, ...opts })[reseau];
  const ig = (e, opts) => sel(e, opts).map((x) => x.handle);
  const tags = (o = {}) => ({ ton: 'normal', commune: false, tourisme: false, ...o });

  // 5 écoles de surf à Biarritz : les 5, la mairie si l'article parle de la commune, l'office pour une sortie, les comptes du surf
  const surf = echelons({
    sujet: ['ecole1', 'ecole2', 'ecole3', 'ecole4', 'ecole5'].map((h, i) => c(h, 'sujet', { abonnes: 1000 * (i + 1) })),
    commune: [c('ville2biarritz', 'commune', { nature: 'mairie' }), c('biarritz_tourisme', 'commune', { nature: 'tourisme' })],
    domaine: [theme('surfingfrance', 'domaine', { abonnes: 50000 }), theme('ripitup.fr')],
  });
  const plan = sel(surf, { tags: tags({ commune: true, tourisme: true }) });
  assert.deepEqual(plan.map((x) => x.handle), ['ecole1', 'ecole2', 'ecole3', 'ecole4', 'ecole5', 'ville2biarritz', 'biarritz_tourisme', 'surfingfrance', 'ripitup.fr']);
  // invitations : cinq, les écoles d'abord (la plus suivie en tête), jamais au-delà de cinq
  const invites = plan.filter((x) => x.inviter).sort((a, b) => a.inviter - b.inviter).map((x) => x.handle);
  assert.deepEqual(invites, ['ecole5', 'ecole4', 'ecole3', 'ecole2', 'ecole1']);
  // sans sujet de sortie : pas d'office de tourisme ; commune décor : pas de mairie
  assert.deepEqual(ig(surf, { tags: tags() }), ['ecole1', 'ecole2', 'ecole3', 'ecole4', 'ecole5', 'surfingfrance', 'ripitup.fr']);

  // la cible d'une critique est taguée (droit de réponse), jamais invitée ; l'association qui l'a lancée, si
  const zoo = echelons({ sujet: [c('zoolapalmyre_officiel', 'sujet', { role: 'cible', abonnes: 90000 }), c('codeanimal', 'sujet', { role: 'acteur', abonnes: 20000 })], domaine: [theme('l214')] });
  const pz = sel(zoo, { tags: tags() });
  assert.deepEqual(pz.map((x) => x.handle), ['zoolapalmyre_officiel', 'codeanimal', 'l214']);
  assert.ok(!pz.find((x) => x.handle === 'zoolapalmyre_officiel').inviter, 'la cible n’est pas invitée');
  assert.deepEqual(pz.filter((x) => x.inviter).map((x) => x.handle), ['codeanimal'], 'article critique : seulement les comptes cités sont invités');

  // drame humain : rien, nulle part ; affaire pénale : pas d'artiste (une personne)
  assert.deepEqual(ig(surf, { tags: tags({ ton: 'drame', commune: true }) }), []);
  assert.deepEqual(sel(surf, { tags: tags({ ton: 'drame' }) }, 'threads'), []);
  assert.deepEqual(ig(echelons({ sujet: [c('promoteur', 'sujet', { type: 'artiste' }), c('societe', 'sujet', { type: 'organisation' })] }), { tags: tags({ ton: 'penal', commune: true }) }), ['societe']);

  // repos : une même mairie pas plus d'une fois par 3 jours, un compte du thème une fois par 7 jours, invité une fois par 14 jours
  const hier = new Date(maintenant - 86400e3).toISOString();
  const dates = { ville2biarritz: { tag: hier }, surfingfrance: { tag: new Date(maintenant - 8 * 86400e3).toISOString(), invitation: hier } };
  const repos = sel(surf, { tags: tags({ commune: true }), dates });
  assert.ok(!repos.some((x) => x.handle === 'ville2biarritz'), 'mairie taguée hier');
  assert.ok(repos.some((x) => x.handle === 'surfingfrance' && !x.inviter), 'tagué, mais invité hier : pas d’invitation');
  // un compte qui a déjà cosigné un post passe juste après le sujet, devant les autres (14/12/2026)
  const parc = echelons({ sujet: [c('parc', 'sujet', { abonnes: 500 }), c('asso', 'sujet', { role: 'acteur', abonnes: 90000 })], domaine: [theme('surfingfrance', 'domaine', { abonnes: 100 })] });
  const rangs = (opts) => sel(parc, { tags: tags(), ...opts }).filter((x) => x.inviter).sort((a, b) => a.inviter - b.inviter).map((x) => x.handle);
  assert.deepEqual(rangs(), ['parc', 'asso', 'surfingfrance']);
  assert.deepEqual(rangs({ dates: { surfingfrance: { accepte: new Date(maintenant - 40 * 86400e3).toISOString() } } }), ['parc', 'surfingfrance', 'asso']);
  // un compte cité dans l'article n'a jamais de repos
  assert.deepEqual(ig(echelons({ sujet: [c('ville2biarritz', 'sujet', { role: 'acteur' })] }), { tags: tags(), dates }), ['ville2biarritz']);

  // douze tags au plus sur Instagram ; Threads et Bluesky : le sujet seul, trois au plus
  const foule = echelons({ sujet: Array.from({ length: 15 }, (_, i) => c(`a${i}`, 'sujet')) });
  assert.equal(ig(foule, { tags: tags() }).length, 12);
  assert.deepEqual(sel(surf, { tags: tags({ commune: true, tourisme: true }) }, 'threads').map((x) => x.handle), ['ecole1', 'ecole2', 'ecole3']);
  // un vivier du thème : rotation, jamais deux articles de suite
  const vin = echelons({ sujet: [c('chateau', 'sujet')], domaine: [theme('vinsdebordeaux', 'domaine', { specifique: true })] });
  assert.deepEqual(ig(vin, { tags: tags(), dernier: { instagram: ['vinsdebordeaux'] } }), ['chateau']);
});

test('l’entité cherchée : la commune pour un lieu d’un seul mot, le nom seul pour un artiste', async () => {
  const { aChercher } = await import('../src/brain/comptes.mjs');
  // « Le Cheverny » se cherche « Le Cheverny Limoges » (@lechevernylimoges), mais le nom écrit
  // dans l'article reste celui que Bluesky et Threads remplacent par la mention
  assert.deepEqual(aChercher({ nom: 'Le Cheverny', role: 'sujet', type: 'lieu' }, 'Limoges'), { nom: 'Le Cheverny Limoges', role: 'sujet', type: 'lieu', nomFixe: 'Le Cheverny', seul: false });
  assert.equal(aChercher({ nom: 'Le Cheverny Limoges', type: 'lieu' }, 'Limoges').nom, 'Le Cheverny Limoges', 'jamais la ville en double');
  assert.equal(aChercher({ nom: 'Cerrone', type: 'artiste' }, 'Bègles').seul, false, 'un artiste d’un seul mot se cherche, par ses formes propres');
  assert.equal(aChercher({ nom: 'Hermione', type: 'evenement' }, 'Bayonne').seul, true, 'un événement d’un seul mot reste réservé à la fiche');
});

test('artistes et festivals : leurs formes propres, et le juste compte', async () => {
  const { variantesTypees, pseudosDuDomaine, estLArtiste } = await import('../src/brain/identite.mjs');
  assert.ok(variantesTypees('Green Paradize Festival', { type: 'evenement' }).includes('greenparadizefest'));
  assert.ok(pseudosDuDomaine('https://greenparadizefestival.com/').includes('greenparadizefest'));
  assert.ok(variantesTypees('Cerrone', { type: 'artiste' }).includes('cerroneofficial'));
  assert.ok(variantesTypees('Morcheeba', { type: 'artiste' }).includes('morcheebaband'));
  assert.deepEqual(variantesTypees('Cerrone', { type: 'lieu' }), [], 'rien de propre à un lieu');
  // un prénom en plus dans le nom affiché est admis ; une petite audience ou un compte de fans, non
  assert.ok(estLArtiste('Cerrone', { nom: 'Marc Cerrone', abonnes: 116882 }));
  assert.ok(!estLArtiste('Cerrone', { nom: 'Cerrone', abonnes: 900 }), 'un mot seul exige une audience d’artiste');
  assert.ok(!estLArtiste('Morcheeba', { nom: 'Morcheeba fans', abonnes: 20000 }));
  assert.ok(estLArtiste('Purple Disco Machine', { nom: 'Purple Disco Machine', abonnes: 1500 }));

  // de bout en bout : le festival par son site, les artistes par leurs formes, avec de vraies données
  const begles = faux({
    liens: { sites: ['https://greenparadizefestival.com/'], instagram: [] },
    comptes: {
      greenparadizefest: ig('greenparadizefest', 'Green Paradize Festival 🪩', 6851, '', 'http://www.greenparadizefestival.com'),
      cerroneofficial: ig('cerroneofficial', 'Marc Cerrone', 116882, '', 'https://www.fanbase.to/Cerrone'),
      morcheebaband: ig('morcheebaband', 'Morcheeba', 78561, 'English band', 'https://morcheeba.uk/pages/shows'),
    },
  });
  const liens = await begles.liensArticle();
  const fest = await identifier({ nom: 'Green Paradize Festival', role: 'sujet', type: 'evenement' }, { liens, outils: begles });
  assert.deepEqual(fest.instagram.map((x) => x.handle), ['greenparadizefest']);
  assert.equal(fest.instagram[0].preuve, PREUVE.DECLAREE, 'il renvoie au site que l’article cite');
  const cerrone = await identifier({ nom: 'Cerrone', role: 'acteur', type: 'artiste', seul: false }, { liens, outils: begles });
  assert.deepEqual(cerrone.instagram.map((x) => x.handle), ['cerroneofficial']);
  const morcheeba = await identifier({ nom: 'Morcheeba', role: 'acteur', type: 'artiste', seul: false }, { liens, outils: begles });
  assert.deepEqual(morcheeba.instagram.map((x) => x.handle), ['morcheebaband'], 'biographie anglaise admise pour un artiste');
});

test('Hendaye : la ville par son vrai site quand la fiche Wikidata ne mène nulle part', async () => {
  const outils = faux({
    // relevé le 06/10/2026 : la fiche indique hendaye.com, qui ne répond plus
    fiches: { Hendaye: { label: 'Hendaye', site: 'http://www.hendaye.com' } },
    sites: {
      'https://www.hendaye.fr/': { insta: ['villehendaye64700'] },
      'https://www.hendaye-tourisme.fr/': { insta: ['hendaye_tourisme_et_commerce'] },
    },
    comptes: {
      villehendaye64700: ig('villehendaye64700', 'Ville d’Hendaye 🐳', 6233, '', 'http://www.hendaye.fr'),
      hendaye_tourisme_et_commerce: ig('hendaye_tourisme_et_commerce', 'Hendaye Tourisme & Commerce', 11689, '', 'http://www.hendaye-tourisme.fr'),
    },
  });
  const mairie = await identifierCommune('Hendaye', { departement: 'Pyrénées-Atlantiques', outils });
  assert.deepEqual(mairie.instagram.map((x) => x.handle), ['villehendaye64700']);
  assert.equal(mairie.instagram[0].preuve, PREUVE.DECLAREE, 'le compte renvoie au site où il a été trouvé');
  const office = await identifierCommune('Hendaye', { departement: 'Pyrénées-Atlantiques', nature: 'tourisme', outils });
  assert.deepEqual(office.instagram.map((x) => x.handle), ['hendaye_tourisme_et_commerce']);

  // sur un site deviné, le nom de la commune seul ne suffit pas : une entreprise peut le porter
  const homonyme = faux({
    sites: { 'https://www.pons.fr/': { insta: ['pons_mobilier'] } },
    comptes: { pons_mobilier: ig('pons_mobilier', 'Pons', 8000, 'Mobilier de bureau', 'https://www.pons.fr') },
  });
  assert.deepEqual((await identifierCommune('Pons', { outils: homonyme })).instagram, []);
});

test('X : jamais le seul compte affiché par un site s’il ne porte pas le nom', async () => {
  // 24/09/2026 : le site de l'Ultra Trail de Pons n'affichait que @RaccourciAgency, son agence web
  const pons = faux({
    liens: { sites: ['https://ultratraildepons.fr/'], instagram: [] },
    sites: { 'https://ultratraildepons.fr/': { insta: ['ultratraildepons_officiel'], x: ['RaccourciAgency'] } },
    comptes: { ultratraildepons_officiel: ig('ultratraildepons_officiel', 'Ultra Trail de Pons', 2400) },
  });
  const r = await identifier({ nom: 'Ultra Trail de Pons', role: 'sujet', type: 'evenement' }, { liens: await pons.liensArticle(), outils: pons });
  assert.deepEqual(r.x, []);
});

test('mémoire des recherches : le doute ne se mémorise jamais comme une absence', async () => {
  // Un quota dépassé pendant la recherche de Bergerac laissait croire que la ville n'avait aucun
  // compte, et ce « rien » aurait été gardé 90 jours.
  const panne = faux({ fiches: { Bergerac: { label: 'Bergerac', insta: 'villedebergerac' } }, incertains: ['villedebergerac'] });
  await resoudreComptes([], { commune: 'Bergerac', departement: 'Dordogne', outils: panne });
  assert.equal(panne.memoire['commune:mairie:bergerac'], undefined, 'rien de mémorisé');

  const sain = faux({ fiches: { Bergerac: { label: 'Bergerac', insta: 'villedebergerac' } }, comptes: { villedebergerac: ig('villedebergerac', 'Ville de Bergerac', 19581) } });
  sain.memoire = { 'commune:mairie:bergerac': { cherche: '2026-09-25T00:00:00Z', instagram: [] } };
  const plan = await resoudreComptes([], { commune: 'Bergerac', departement: 'Dordogne', outils: sain });
  assert.equal(sain.memoire['commune:mairie:bergerac'].v, 3, 'une recherche d’une version précédente est refaite');
  assert.deepEqual(sain.memoire['commune:mairie:bergerac'].instagram.map((c) => c.handle), ['villedebergerac']);
  // 03/12/2026 : la mairie n'est plus taguée d'office (seulement si l'article la fait agir)
  assert.ok(!plan.instagram.some((c) => c.handle === 'villedebergerac'));
});

test('mentions Bluesky et Threads : trois au plus, le nom remplacé, les autres en dernière ligne', () => {
  const comptes = [
    { nom: 'Festival de la BD', handle: 'bdangouleme.bsky.social' },
    { nom: 'Angoulême', handle: 'villeangouleme.bsky.social', thematique: true },
    { nom: 'bande dessinée', handle: 'citebd.bsky.social', thematique: true },
    { nom: 'x', handle: 'quatrieme.bsky.social', thematique: true },
  ];
  const { texte, places } = placerMentions('Le Festival de la BD dévoile sa sélection.', comptes);
  assert.equal(texte, 'Le @bdangouleme.bsky.social dévoile sa sélection.\n@villeangouleme.bsky.social @citebd.bsky.social');
  assert.equal(places.length, 3, 'jamais plus de trois');
  // un nom de domaine n'est jamais remplacé en plein texte, et le texte prime sur les mentions
  const court = placerMentions('Sélection de bande dessinée.', comptes.slice(2), { tient: (t) => t.length <= 60 });
  assert.equal(court.texte, 'Sélection de bande dessinée.\n@citebd.bsky.social');
  assert.equal(placerMentions('Texte', comptes, { tient: (t) => t.length <= 5 }).places.length, 0);
});

test('choix de Rem (config/tags-choix.json) : « Ne plus taguer » et « Remettre » priment, un fichier abîmé ne casse rien', async () => {
  const { lireChoixTags, exclusDe } = await import('../src/brain/comptes.mjs');
  const choix = lireChoixTags(() => JSON.stringify({ v: 1, jamais: { WWFFrance: '2026-12-03' }, remettre: { paysbasque_net: '2026-12-03' } }));
  assert.deepEqual(choix, { jamais: ['wwffrance'], remettre: ['paysbasque_net'] });
  assert.deepEqual(exclusDe({ exclus: ['paysbasque_net', 'autre'] }, choix), ['autre', 'wwffrance'], 'remis : sort de /jamais ; « ne plus taguer » : exclu');
  assert.deepEqual(lireChoixTags(() => '{abîmé'), { jamais: [], remettre: [] });
  assert.deepEqual(lireChoixTags(() => { throw new Error('absent'); }), { jamais: [], remettre: [] });
  assert.deepEqual(lireChoixTags(() => JSON.stringify({ jamais: { 'pas un pseudo !': 1 } })).jamais, [], 'seulement des pseudos valides');
});

test('relecture du 03/12/2026 : secours, affaire pénale, filet du drame, repos à la publication', async () => {
  const { selectionner, jugementTags, evoqueUnDrame, appliquerRepos } = await import('../src/brain/comptes.mjs');
  const c = (handle, echelon, extra = {}) => ({ handle, echelon, role: echelon === 'sujet' ? 'sujet' : echelon, ...extra });
  const pour = (v) => ({ instagram: v, threads: v, bluesky: v, x: v });
  const e = { sujet: pour([[c('club', 'sujet', { type: 'organisation' }), c('elu', 'sujet', { type: 'personne', role: 'acteur' })]]), commune: pour([[c('ville', 'commune', { nature: 'mairie' })]]), domaine: pour([[c('surfingfrance', 'domaine', { role: 'theme' })]]) };
  const ig = (tags) => selectionner(e, { tags })['instagram'];
  // secours : les comptes cités seulement, aucune invitation
  const secours = ig({ ton: 'normal', commune: true, tourisme: false, secours: true });
  assert.deepEqual(secours.map((x) => x.handle), ['club', 'elu']);
  assert.ok(!secours.some((x) => x.inviter));
  // affaire pénale : aucune personne, aucune invitation
  const penal = ig({ ton: 'penal', commune: false, tourisme: false });
  assert.deepEqual(penal.map((x) => x.handle), ['club', 'surfingfrance']);
  assert.ok(!penal.some((x) => x.inviter));
  // dossier ancien (sans jugement) : tags, pas d'invitation
  assert.ok(!ig({ ton: 'normal', commune: false, tourisme: false, inviter: false }).some((x) => x.inviter));
  // Threads : jamais un compte de thème non cité ni une source
  const th = selectionner({ sujet: pour([[c('fest', 'sujet'), c('wwf', 'sujet', { role: 'theme' }), c('labo', 'sujet', { role: 'source' })]]) }, { tags: { ton: 'normal', commune: false, tourisme: false } }).threads;
  assert.deepEqual(th.map((x) => x.handle), ['fest']);
  // jugement
  assert.equal(jugementTags({ source: 'fallback' }, { title: 'Un surfeur meurt noyé à Lacanau' }).ton, 'drame');
  assert.equal(jugementTags({ source: 'fallback' }, { title: 'Festival de surf' }).secours, true);
  assert.equal(jugementTags({ source: 'ia', sensible: true, tags: { ton: 'normal', commune: true, tourisme: false } }, { title: 'Agressée dans le tram à Bordeaux' }).ton, 'drame');
  assert.equal(jugementTags({ source: 'ia', sensible: false }, { title: 'x' }).inviter, false, 'dossier sans jugement');
  assert.ok(evoqueUnDrame('Décès du chanteur') && !evoqueUnDrame('Un violon de 1700'));
  // repos à la publication : la mairie taguée hier sort, une invitation trop récente tombe, les rangs se resserrent
  const maintenant = Date.parse('2026-12-05T12:00:00Z');
  const hier = '2026-12-04T12:00:00Z';
  const plan = [{ handle: 'a', echelon: 'sujet', role: 'sujet', inviter: 1 }, { handle: 'ville', echelon: 'commune', role: 'commune', inviter: 2 }, { handle: 'wwf', echelon: 'domaine', role: 'theme', inviter: 3 }, { handle: 'lpo', echelon: 'domaine', role: 'theme', inviter: 4 }];
  const r = appliquerRepos(plan, { ville: { tag: hier }, wwf: { tag: '2026-11-20T00:00:00Z', invitation: hier } }, maintenant);
  assert.deepEqual(r.map((x) => [x.handle, x.inviter ?? null]), [['a', 1], ['wwf', null], ['lpo', 2]]);
});

test('texte de l’article : depuis <article>, jamais le CSS de l’en-tête ; entités et tableaux', async () => {
  const { extraireTexte } = await import('../src/sources/article.mjs');
  const page = `<html><head><style>.wd-entry-content{color:red}</style></head><body><article><div class="wd-entry-content entry-content"><p>Au zoo de La Palmyre, 1200&#215;675 pixels &amp; plus.</p><table><tr><td>Lundi</td><td>10 h</td></tr></table><blockquote class="instagram-media">Une publication partagée par Zoo (@zoolapalmyre_officiel)</blockquote><figure><figcaption>© Photo</figcaption></figure></div></article><footer>@lovaquitaine</footer></body></html>`;
  const r = extraireTexte(page);
  assert.ok(r.texte.startsWith('Au zoo de La Palmyre, 1200×675 pixels & plus.'), r.texte);
  assert.ok(r.texte.includes('Lundi | 10 h'), 'cellules séparées');
  assert.ok(!r.texte.includes('color:red') && !r.texte.includes('© Photo'));
  assert.deepEqual(r.instagram, ['zoolapalmyre_officiel']);
  assert.deepEqual(extraireTexte('<html>rien</html>'), { texte: '', instagram: [] });
});

test('comptes de référence par thème : choisis par le rédacteur, ancrés dans leur lieu, jamais une collectivité', async () => {
  const { comptesDesThemes, selectionner } = await import('../src/brain/comptes.mjs');
  const table = {
    zoos: { nom: 'Zoos', comptes: [{ handle: 'zoopessac', lieux: ['Gironde'], inviter: true }, { handle: 'la_spa', inviter: false }, { handle: 'agen_ville', inviter: true }] },
    landes: { nom: 'Landes', lieux: ['Landes', 'Dax'], comptes: [{ handle: 'landescommunaute', inviter: true }] },
  };
  const tous = ['zoopessac', 'la_spa', 'agen_ville'];
  assert.deepEqual(comptesDesThemes(tous, { ancrage: 'Charente-Maritime La Palmyre', table }).map((c) => c.handle), ['la_spa'], 'le zoo girondin ne sert pas en Charente-Maritime ; la mairie jamais');
  assert.deepEqual(comptesDesThemes(tous, { ancrage: 'Gironde Pessac', table }).map((c) => c.handle), ['zoopessac', 'la_spa']);
  assert.deepEqual(comptesDesThemes(['landescommunaute'], { ancrage: 'Gironde', table }), [], 'thème ancré : seulement si l’article s’y passe');
  assert.deepEqual(comptesDesThemes(['invente_par_ia'], { table }), [], 'jamais un pseudo absent de la table');
  const { comptesProposes } = await import('../src/brain/comptes.mjs');
  const tz = { zoos: { nom: 'Zoos', motsCles: ['zoo', 'girafe'], comptes: table.zoos.comptes }, landes: { ...table.landes, motsCles: ['landes'] } };
  assert.deepEqual(comptesProposes('Pétition au zoo de La Palmyre', { table: tz }).map((c) => c.handle), ['zoopessac', 'la_spa'], 'proposés : les comptes du thème touché, sans mairie');
  assert.deepEqual(comptesProposes('Un zoologue', { table: tz }), [], 'mot entier seulement');
  // dans la sélection : à la place des viviers à mots-clés ; « tag seulement » jamais invité
  const pour = (v) => ({ instagram: v, threads: v, bluesky: v, x: v });
  const e = { sujet: pour([[{ handle: 'fest', echelon: 'sujet', role: 'sujet' }]]), domaine: pour([[{ handle: 'ancien', echelon: 'domaine', role: 'theme' }]]), theme: { instagram: [comptesDesThemes(['zoopessac', 'la_spa'], { ancrage: 'Gironde', table })] } };
  const plan = selectionner(e, { tags: { ton: 'normal', commune: false, tourisme: false } }).instagram;
  assert.deepEqual(plan.map((x) => x.handle), ['fest', 'zoopessac', 'la_spa']);
  assert.deepEqual(plan.filter((x) => x.inviter).map((x) => x.handle), ['fest', 'zoopessac'], 'la_spa : tag seulement');
});

test('depuis le domaine : deux mots propres distincts, pas le même mot compté deux fois', async () => {
  // 12/12/2026 : « Syndicat des Bordeaux et Bordeaux Supérieur », site bordeaux.com → @bordeaux, le compte de la ville
  const vins = faux({
    fiches: { 'Syndicat des Bordeaux et Bordeaux Supérieur': { label: 'Syndicat des Bordeaux et Bordeaux Supérieur', site: 'https://www.bordeaux.com/fr' } },
    comptes: { bordeaux: ig('bordeaux', 'Bordeaux', 250000, 'Compte officiel de la ville de Bordeaux') },
  });
  const r = await identifier({ nom: 'Syndicat des Bordeaux et Bordeaux Supérieur', role: 'sujet' }, { outils: vins });
  assert.deepEqual(r.instagram.map((c) => c.handle), []);
});
