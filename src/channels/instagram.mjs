import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { frenchTypography, splitAround } from '../brain/editorial.mjs';
import { fallbackDossier } from '../brain/fallback.mjs';
import { loadSource, cropTo, SLIDE, STORY } from '../media/crop.mjs';
import { createRenderer } from '../media/render.mjs';
import { uploadFiles, assertPublic } from '../storage/ftp.mjs';
import { sendDocument } from './telegram.mjs';
import { notificationActive, story as storyMessage, storyNonEnvoyee } from './messages.mjs';
import { unSeul, signaler } from './problemes.mjs';
import { createGraph, GraphError } from './meta-graph.mjs';
import { MAX_MENTIONS } from '../brain/comptes.mjs';
import { PREUVE } from '../brain/decouverte.mjs';
import { fold } from '../brain/annuaire.mjs';
import { GuardError, DeferError, sansSecret } from '../core/errors.mjs';
import { config, fromRoot } from '../core/config.mjs';

export const id = 'instagram';

const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));
const MIN_SOURCE_WIDTH = 1200;
const MAX_DESC = 300;
// Depuis le 06/10/2026, le plafond est celui de la sélection (src/brain/comptes.mjs) : cinq, pour le
// sujet entier (un festival et ses têtes d'affiche) et la ville.
const MAX_TAGS = MAX_MENTIONS.instagram;

// Collaboration : le compte au cœur de l'article est invité à cosigner le post. S'il accepte, le post
// paraît aussi sur son profil, devant ses abonnés — le levier gratuit le plus fort pour être
// découvert. Seulement le sujet lui-même (le festival, le restaurant, le club), deux au plus : ni les
// artistes à l'affiche, ni la ville, qu'on tague sans leur demander de cosigner. Meta en admet trois.
// Depuis le 03/12/2026 : jamais une collectivité (mairie, office de tourisme, département) ni un compte
// national (plus de NATIONAL abonnés) : ils n'acceptent pas, et la demande passe pour du démarchage.
// Le compte principal seul, et seulement s'il est prouvé (déclaré) : jamais un compte « lié » de la table.
export const COLLABORATEURS_MAX = 1;
export const NATIONAL = 100000;
// pseudo d'une collectivité : ville (pas Villeneuve), mairie, métropole, agglo, département, région, office de tourisme
const COLLECTIVITE = /ville(?!neuve|franche)|mairie|metropole|agglo|departement|region(?!al)|tourisme|^ma_/;
// territoires : la commune, le département, la rubrique de l'article — une entité qui porte leur nom est une collectivité
export const estCollectivite = (c, territoires = []) => COLLECTIVITE.test(String(c.handle ?? '').toLowerCase())
  || /^(ville|mairie|office de tourisme|département|conseil départemental|région)\b/i.test(String(c.nom ?? '').trim())
  || territoires.filter(Boolean).some((t) => fold(t) === fold(c.nom));
export const collaborateurs = (comptes = [], { territoires = [] } = {}) => comptes
  .filter((c) => c.echelon === 'sujet' && c.role === 'sujet' && !c.lie && (c.preuve ?? PREUVE.DECLAREE) >= PREUVE.DECLAREE
    && !estCollectivite(c, territoires) && !((c.abonnes ?? 0) > NATIONAL))
  .slice(0, COLLABORATEURS_MAX)
  .map((c) => c.handle);
const DEFAULT_PUBLIC = 'https://passion-aquitaine.ouest-france.fr/social';
// ligne « vide » en U+2800 : Instagram supprime les lignes réellement vides
const BLANK_LINE = '⠀';
const show = (s) => s.replace(/ /g, '⍽').replace(/ /g, '·'); // espaces visibles dans le journal

// Texte, ligne vide, renvoi vers le site, ligne vide, 3 hashtags
export function buildCaption(dossier, description) {
  // Sans IA, le dossier de secours écrit lui aussi un texte Instagram : la description de l'article,
  // fermée par un emoji du sujet. Retomber sur la description brute, comme avant le 23/09/2026,
  // publiait une légende sans aucun emoji — c'est ce qu'on a vu sur le post des lodges du Reynou.
  const raw = ed.instagramCaptionSource === 'ai' ? (dossier.instagram?.texte?.trim() || description) : description;
  // une ligne blanche (U+2800) entre chaque paragraphe
  const text = raw.split('\n').map((l) => l.trim()).filter(Boolean).join(`\n${BLANK_LINE}\n`);
  return [text, BLANK_LINE, '➡️ Article complet sur le site Passion Aquitaine', BLANK_LINE, dossier.instagram.hashtags.join(' ')].join('\n');
}

// Rendu des 3 visuels + garde-fous de contenu ; GuardError si l'article ne peut pas être publié
export async function prepare(article, { dossier = fallbackDossier(article), renderer: shared, log = console.log } = {}) {
  log(`\n━━ ${article.title}\n   ${article.link}`);
  const parts = splitAround(dossier.visuel.titre, dossier.visuel.surlignage);
  const description = frenchTypography(article.description);
  // 2ᵉ image : texte rédigé par l'IA, sinon la description de l'article
  const slideText = dossier.visuel.description?.trim() || description;
  log(`   [${dossier.source}] Rubrique : ${dossier.rubrique} | Titre : ${show(dossier.visuel.titre)} | Surligné : « ${show(parts.highlight)} » | ${dossier.instagram.hashtags.join(' ')}`);

  const problems = [];
  let source = null;
  if (!article.image) {
    problems.push('aucune image (enclosure) dans le flux');
  } else {
    source = await loadSource(article.image);
    log(`   Image source : ${source.width}x${source.height}`);
    if (source.width < MIN_SOURCE_WIDTH) problems.push(`image source trop petite : ${source.width}px de large (min ${MIN_SOURCE_WIDTH})`);
  }
  if (!slideText) problems.push('description vide');
  else if (slideText.length > MAX_DESC) problems.push(`texte de la 2ᵉ image trop long : ${slideText.length} caractères (max ${MAX_DESC})`);
  if (!source) throw new GuardError(article, problems);

  const renderer = shared ?? (await createRenderer());
  let slides;
  try {
    const [photo, storyPhoto] = await Promise.all([cropTo(source, SLIDE), cropTo(source, STORY)]);
    log(`   Cadrage : ${photo.info} | story : ${storyPhoto.info}`);
    const common = { rubrique: dossier.rubrique, ...parts };
    slides = {
      s1: await renderer.render('slide1', { ...common, photo: photo.buffer, darken: photo.darken }),
      s2: await renderer.render('slide2', { description: slideText }),
      story: await renderer.render('story', { ...common, photo: storyPhoto.buffer, darken: storyPhoto.darken }),
    };
  } finally {
    if (!shared) await renderer.close();
  }
  const fmt = ({ size, fits }) => `${size}px${fits ? '' : ' (NE TIENT PAS)'}`;
  log(`   Police : titre ${fmt(slides.s1.title)} · story ${fmt(slides.story.title)} · description ${fmt(slides.s2.description)}`);
  if (!slides.s1.title.fits) problems.push('titre trop long : ne tient pas à 44 px sur 4 lignes (slide 1)');
  // story : plus envoyée depuis le 03/12/2026, son titre ne bloque plus le carrousel
  if (!slides.s2.description.fits) problems.push('description trop longue : ne tient pas à 40 px sur 9 lignes');

  // fichiers écrits même bloqués, pour contrôle visuel
  const stamp = new Date(article.date).toISOString().slice(0, 10).replaceAll('-', '');
  const base = `${stamp}-${createHash('sha1').update(article.guid).digest('hex').slice(0, 8)}`;
  const files = [
    { name: `${base}-1.jpg`, buffer: slides.s1.buffer },
    { name: `${base}-2.jpg`, buffer: slides.s2.buffer },
    { name: `${base}-story.jpg`, buffer: slides.story.buffer },
  ];
  await mkdir(fromRoot('out'), { recursive: true });
  await Promise.all(files.map((f) => writeFile(fromRoot('out', f.name), f.buffer)));

  if (problems.length) throw new GuardError(article, problems);
  return { article, dossier, files, caption: buildCaption(dossier, description) };
}

// Dépôt FTP + vérification des URL publiques
export async function stage(pkg) {
  await uploadFiles(pkg.files, {
    host: process.env.SFTP_HOST,
    user: process.env.SFTP_USER,
    pass: process.env.SFTP_PASS,
    dir: process.env.SFTP_DIR,
  });
  const base = (process.env.PUBLIC_BASE_URL || DEFAULT_PUBLIC).replace(/\/+$/, '');
  const urls = pkg.files.map((f) => `${base}/${f.name}`);
  for (const url of urls) await assertPublic(url);
  return urls;
}

// Un compte renommé ou passé en privé ne doit jamais empêcher la publication. Depuis le 03/12/2026, on
// ne retire que le tag refusé : chaque tag est essayé seul (un conteneur non publié chacun), les bons
// sont reposés ensemble. Rend l'image et la trace : tags posés, tags refusés avec la raison de Meta.
// Refus certain : Meta rejette un paramètre (code 100, ou un sous-code d'identification). Quota, panne
// ou réseau ne disent rien du compte : le tag est alors « incertain », jamais compté contre lui.
// Quota, restriction (config.restriction) et jeton : rien à voir avec un tag — l'erreur remonte telle quelle
const RESTRICTION = new Set([4, 17, 32, 190, 368, 613, ...(config.restriction?.codes ?? [])]);
const sousRestriction = (e) => RESTRICTION.has(e?.code) || (config.restriction?.subcodes ?? []).includes(e?.subcode);
const refusCertain = (e) => e instanceof GraphError && !sousRestriction(e) && (e.code === 100 || Boolean(e.subcode));
// la raison va dans l'historique public : ni jeton, ni identifiant de trace Meta
const raisonPublique = (e) => sansSecret(String(e?.message ?? e).replace(/\(?\s*fbtrace[_ ]?(id)?[^)]*\)?/gi, '')).trim().slice(0, 200);

export async function creerImage(graph, url, userTags, altText, log = console.error) {
  const trace = { poses: userTags.map((u) => u.username), refuses: [], incertains: [] };
  try {
    return { id: await graph.createImage(url, { carouselItem: true, userTags, altText }), trace };
  } catch (err) {
    if (!userTags.length || !(err instanceof GraphError) || sousRestriction(err)) throw err;
    // Témoin sans tag : s'il échoue aussi, la cause n'est pas un tag — l'erreur d'origine remonte, rien n'est noté
    let temoin;
    try {
      temoin = await graph.createImage(url, { carouselItem: true, altText });
    } catch {
      throw err;
    }
    log(`   Mentions refusées ensemble : ${raisonPublique(err)} — essai une par une`);
    const bons = [];
    for (const u of userTags) {
      try {
        await graph.createImage(url, { carouselItem: true, userTags: [u], altText });
        bons.push(u);
      } catch (e) {
        if (sousRestriction(e)) throw e; // limite atteinte en cours d'essai : on s'arrête là
        (refusCertain(e) ? trace.refuses : trace.incertains).push({ handle: u.username, raison: raisonPublique(e) });
        log(`   @${u.username} ${refusCertain(e) ? 'refusé' : 'non posé (cause incertaine)'} : ${raisonPublique(e)}`);
      }
    }
    trace.poses = [];
    if (!bons.length) return { id: temoin, trace };
    // les tags gardés reprennent une répartition régulière
    const places = bons.map((u, i) => ({ ...u, x: (i + 0.5) / bons.length }));
    try {
      const id = await graph.createImage(url, { carouselItem: true, userTags: places, altText });
      trace.poses = bons.map((u) => u.username);
      return { id, trace };
    } catch (e) {
      // acceptés un par un mais refusés ensemble : le témoin part, sans tag
      log(`   Tags acceptés seuls, refusés ensemble : ${raisonPublique(e)} — image sans tag`);
      trace.incertains.push(...bons.map((u) => ({ handle: u.username, raison: 'refusés ensemble' })));
      return { id: temoin, trace };
    }
  }
}

// Idem pour la collaboration puis le lieu : une invitation que Meta refuse (compte privé, ou qui
// n'accepte pas les collaborations) ou un identifiant de lieu devenu invalide ne bloquent jamais le
// post. On retire d'abord l'invitation, puis le lieu.
// Rend l'identifiant du carrousel et les invitations réellement envoyées.
export async function creerCarrousel(graph, children, caption, { locationId = null, collaborators = [] } = {}, log = console.error) {
  try {
    return { id: await graph.createCarousel(children, caption, { locationId, collaborators }), collaborateurs: collaborators };
  } catch (err) {
    if (collaborators.length) {
      log(`   Collaboration abandonnée : ${err.message}`);
      return creerCarrousel(graph, children, caption, { locationId }, log);
    }
    if (!locationId) throw err;
    log(`   Lieu abandonné : ${err.message}`);
    return { id: await graph.createCarousel(children, caption), collaborateurs: [] };
  }
}

// Carrousel Instagram + story envoyée sur Telegram
export async function publish(pkg, { channel }) {
  const graph = createGraph({ userId: process.env.IG_USER_ID, token: process.env.IG_TOKEN, version: process.env.GRAPH_VERSION });
  const { usage } = await graph.publishingLimit();
  if (usage >= channel.maxPer24h) throw new DeferError(`quota atteint : ${usage} publications sur 24 h`);

  const [url1, url2, storyUrl] = await stage(pkg);
  // mentions posées sur la 1ʳᵉ image (invisibles dans le texte), lieu porté par le carrousel
  const comptes = (pkg.dossier.comptes?.instagram ?? []).slice(0, MAX_TAGS);
  // répartition régulière : 1 tag au centre, 2 aux quarts, 3 aux sixièmes — jamais hors du cadre
  const userTags = comptes.map((c, i) => ({ username: c.handle, x: (i + 0.5) / comptes.length, y: 0.9 }));
  const lieu = pkg.dossier.lieu ?? null;
  if (userTags.length) console.log(`   Mentions : ${comptes.map((c) => `@${c.handle}`).join(' ')}`);
  const invites = collaborateurs(comptes, { territoires: [pkg.dossier.commune, pkg.dossier.lieuSource?.departement, pkg.dossier.rubrique] });
  if (invites.length) console.log(`   Collaboration proposée : ${invites.map((h) => `@${h}`).join(' ')}`);
  if (lieu) console.log(`   Lieu : ${lieu.nom} (${lieu.niveau})`);

  // la 1ʳᵉ image porte la description du sujet ; la 2ᵉ n'est que du texte, son texte alternatif est ce texte
  const alts = [pkg.dossier.visuel?.texte_alternatif ?? '', pkg.dossier.visuel?.description ?? ''];
  const children = [];
  let tags = { poses: [], refuses: [] };
  for (const [i, url] of [url1, url2].entries()) {
    const { id: enfant, trace } = await creerImage(graph, url, i === 0 ? userTags : [], alts[i]);
    if (i === 0) tags = trace;
    children.push(enfant);
  }
  for (const child of children) await graph.waitFinished(child);
  const { id: carousel, collaborateurs: proposes } = await creerCarrousel(graph, children, pkg.caption, { locationId: lieu?.id ?? null, collaborators: invites.filter((h) => tags.poses.includes(h)) }); // seulement un compte dont le tag est passé
  await graph.waitFinished(carousel);
  // Si Meta n'est toujours pas prêt après les reprises, l'article n'y est pour rien : on reporte
  // sans consommer d'essai, comme pour le quota. Trois échecs auraient abandonné la publication.
  let mediaId;
  try {
    mediaId = await graph.publish(carousel);
  } catch (err) {
    if (err.code === 9007 || err.subcode === 2207027) throw new DeferError(`Instagram n’a pas fini de préparer le carrousel (${err.message})`);
    throw err;
  }
  // permalien pour l'avis Telegram : un échec ici ne doit rien casser, le post est déjà en ligne
  const lien = await graph.permalink(mediaId).catch(() => null);

  // story : envoi manuel, non bloquant, UN message (l'image et ses boutons), une fois par article
  try {
    // la story se coupe dans les réglages (config/notifications.json)
    if (!notificationActive('story')) console.log('   Story non envoyée : coupée dans les réglages');
    else {
      const message = storyMessage({
        titre: pkg.article.title,
        lienArticle: pkg.article.link,
        comptes: comptes.map((c) => c.handle),
        // la story se tague à la main : le nom du lieu suffit, même sans identifiant Meta
        lieu: pkg.dossier.lieuNom ?? lieu?.nom ?? null,
      });
      await unSeul(`story:${pkg.article.guid}`, () => sendDocument(pkg.files[2].buffer, 'story.jpg', { caption: message.text, reply_markup: message.reply_markup }));
    }
  } catch (e) {
    // le carrousel est en ligne : on ne rejoue rien, on prévient avec l'image et le lien
    console.error(`   Story non envoyée : ${e.message}\n   ${storyUrl}`);
    await signaler(`story-non-envoyee:${pkg.article.guid}`, {
      type: 'story', rappel: false, dureeJours: 1,
      message: storyNonEnvoyee({ titre: pkg.article.title, imageUrl: storyUrl, lienArticle: pkg.article.link }),
    });
  }
  // trace des tags (03/12/2026) : qui, pourquoi (échelon, rôle, preuve), et ce que Meta a accepté
  const detail = (h) => {
    const c = comptes.find((x) => x.handle === h) ?? {};
    return { handle: h, nom: c.nom ?? '', echelon: c.echelon ?? null, role: c.role ?? null, preuve: c.preuve ?? null, abonnes: c.abonnes ?? null };
  };
  return { mediaId, lien, collaborateurs: proposes, tags: { poses: tags.poses.map(detail), refuses: tags.refuses.map((r) => ({ ...detail(r.handle), raison: r.raison })) } };
}
