import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { frenchTypography, splitAround } from '../brain/editorial.mjs';
import { fallbackDossier } from '../brain/fallback.mjs';
import { lireArticle, creditUne } from '../sources/article.mjs';
import { loadSource, cropTo, SLIDE, STORY } from '../media/crop.mjs';
import { createRenderer } from '../media/render.mjs';
import { uploadFiles, assertPublic } from '../storage/ftp.mjs';
import { createGraph, GraphError } from './meta-graph.mjs';
import { MAX_MENTIONS, COLLABORATEURS_MAX } from '../brain/comptes.mjs';
import { GuardError, DeferError, sansSecret, panneReseau } from '../core/errors.mjs';
import { config, fromRoot } from '../core/config.mjs';
import { traceReel } from './reels.mjs';

export const id = 'instagram';

const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));
const MIN_SOURCE_WIDTH = 1200;
// Plafond de la sélection (src/brain/comptes.mjs) : douze tags, tous sur la première image (décision de Rem, 03/12/2026).
const MAX_TAGS = MAX_MENTIONS.instagram;

// Collaboration : un compte invité à cosigner qui accepte fait paraître le post sur son profil, devant
// ses abonnés — le levier gratuit le plus fort. Doctrine de Rem (03/12/2026) : le maximum quand c'est
// pertinent. La sélection classe les invités (`inviter` : 1, 2…) : le sujet, les acteurs, la source, la
// tutelle, la mairie ou le tourisme concernés, les comptes du thème ; jamais la cible d'une critique.
export { COLLABORATEURS_MAX };
export const collaborateurs = (comptes = []) => comptes
  .filter((c) => c.inviter)
  .sort((a, b) => a.inviter - b.inviter)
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
  return [text, BLANK_LINE, '➡️ Article complet : lien en bio', BLANK_LINE, dossier.instagram.hashtags.join(' ')].join('\n');
}

// Rendu des 3 visuels + garde-fous de contenu ; GuardError si l'article ne peut pas être publié
// reel : { videoUrl, coverUrl, fiche } quand la vidéo de ce post est prête (src/channels/reels.mjs) ; le carrousel est
// préparé dans tous les cas, il part si Meta refuse le Reel
export async function prepare(article, { dossier = fallbackDossier(article), renderer: shared, log = console.log, reel = null } = {}) {
  log(`\n━━ ${article.title}\n   ${article.link}`);
  const parts = splitAround(dossier.visuel.titre, dossier.visuel.surlignage);
  const description = frenchTypography(article.description);
  log(`   [${dossier.source}] Rubrique : ${dossier.rubrique} | Titre : ${show(dossier.visuel.titre)} | Surligné : « ${show(parts.highlight)} » | ${dossier.instagram.hashtags.join(' ')}`);

  const problems = [];
  let source = null;
  if (!article.image) {
    problems.push('aucune image (enclosure) dans le flux');
  } else {
    source = await loadSource(article.image, { titre: article.title });
    log(`   Image source : ${source.width}x${source.height}`);
    if (source.width < MIN_SOURCE_WIDTH) problems.push(`image source trop petite : ${source.width}px de large (min ${MIN_SOURCE_WIDTH})`);
  }
  if (!source) throw new GuardError(article, problems);

  // Carrousel (maquettes v3 du 03/12/2026) : slide 2 « L'essentiel » avec le sujet en gros, slide 3 la
  // 2ᵉ photo de l'article et son accroche ; sans 2ᵉ photo ou sans accroche, 2 slides. Sans « L'essentiel »
  // (rédacteur injoignable, ou carrousel impossible même redemandé) : la photo seule. L'ancien carrousel
  // (photo, puis aplat rouge) ne part plus depuis le 16/12/2026.
  const v = dossier.visuel ?? {};
  const nouveau = Array.isArray(v.essentiel) && v.essentiel.length === 3 && Boolean(v.sujet?.trim());
  let n = 0; // nombre de slides du carrousel ; 0 : la photo seule
  const renderer = shared ?? (await createRenderer());
  let slides;
  let alt3 = '';
  try {
    const [photo, storyPhoto] = await Promise.all([cropTo(source, SLIDE), cropTo(source, STORY)]);
    log(`   Cadrage : ${photo.info} | story : ${storyPhoto.info}`);
    const common = { rubrique: dossier.rubrique, ...parts };
    const credit = await creditUne(article.link);
    const seconde = nouveau && v.accroche?.trim() ? await secondePhoto(article).catch(() => null) : null;
    n = nouveau ? (seconde ? 3 : 2) : 0;
    const une = () => renderer.render('slide1', { ...common, photo: photo.buffer, darken: photo.darken, credit, suite: n ? `1/${n}` : null });
    const essentiel = () => renderer.renderSlide('essentiel', { photo: photo.buffer, rubrique: dossier.rubrique, sujet: v.sujet, essentiel: v.essentiel, n });
    slides = { s1: await une(), story: await renderer.render('story', { ...common, photo: storyPhoto.buffer, darken: storyPhoto.darken }) };
    if (n) {
      try {
        slides.s2 = await essentiel();
        if (!slides.s2.tient) throw new Error('« L’essentiel » trop chargé');
        if (n === 3) {
          try {
            slides.s3 = await renderer.renderSlide('detail', { photo: seconde.photo.buffer, rubrique: dossier.rubrique, sujet: v.sujet, accroche: v.accroche, credit: seconde.credit });
            if (!slides.s3.tient) throw new Error('accroche trop longue');
            alt3 = `${seconde.legende || v.accroche}`;
          } catch (e) {
            // la 3ᵉ ne tient pas : 2 slides, repères refaits
            log(`   3ᵉ slide impossible (${e.message}) : 2 slides`);
            n = 2;
            [slides.s1, slides.s2] = [await une(), await essentiel()];
          }
        }
        log(`   Carrousel à ${n} slides${n === 3 ? ` : 2ᵉ photo (${seconde.credit})` : v.accroche?.trim() ? ' (pas de 2ᵉ photo créditée)' : ' (sans accroche)'}${credit ? ` · crédit de la une : ${credit}` : ''}`);
      } catch (e) {
        // « L'essentiel » qui ne tient pas ou un rendu en échec : la photo seule plutôt qu'un post bloqué
        log(`   Carrousel impossible (${e.message}) : la photo seule`);
        n = 0;
        slides.s1 = await une();
      }
    } else log('   Pas de « L’essentiel » dans le dossier : la photo seule');
  } finally {
    if (!shared) await renderer.close();
  }
  const fmt = ({ size, fits }) => `${size}px${fits ? '' : ' (NE TIENT PAS)'}`;
  log(`   Police : titre ${fmt(slides.s1.title)} · story ${fmt(slides.story.title)}`);
  if (!slides.s1.title.fits) problems.push('titre trop long : ne tient pas à 44 px sur 4 lignes (slide 1)');
  // story : plus envoyée depuis le 03/12/2026, son titre ne bloque plus le carrousel

  // fichiers écrits même bloqués, pour contrôle visuel
  const stamp = new Date(article.date).toISOString().slice(0, 10).replaceAll('-', '');
  const base = `${stamp}-${createHash('sha1').update(article.guid).digest('hex').slice(0, 8)}`;
  const files = [
    { name: `${base}-1.jpg`, buffer: slides.s1.buffer },
    ...(n ? [{ name: `${base}-2.jpg`, buffer: slides.s2.buffer }] : []),
    ...(n === 3 ? [{ name: `${base}-3.jpg`, buffer: slides.s3.buffer }] : []),
    { name: `${base}-story.jpg`, buffer: slides.story.buffer },
  ];
  await mkdir(fromRoot('out'), { recursive: true });
  await Promise.all(files.map((f) => writeFile(fromRoot('out', f.name), f.buffer)));

  if (problems.length) throw new GuardError(article, problems);
  // textes alternatifs, image par image
  const alts = [v.texte_alternatif ?? '', ...(n ? [`${v.sujet}. L’essentiel : ${v.essentiel.map((f) => `${f.gros}, ${f.texte}`).join('. ')}`] : []), ...(n === 3 ? [alt3] : [])];
  return { article, dossier, files, alts, caption: buildCaption(dossier, description), ...(reel?.videoUrl ? { reel } : {}) };
}

// 2ᵉ photo de l'article pour la 3ᵉ slide : une autre que celle du titre, jamais une image générée par IA,
// assez grande ; null sinon (le carrousel n'a alors que 2 slides)
const nomImage = (u) => String(u ?? '').split('/').pop().replace(/\.(jpe?g|png|webp)(\.webp)?$/i, '')
  .replace(/-\d+x\d+$/, '').replace(/-(scaled|rotated)$/, '').replace(/-e\d+$/, '');
// crédit exigé : une photo sans auteur connu ne part pas sur Instagram
export async function secondePhoto(article, { lire = lireArticle, charger = loadSource, cadrer = cropTo } = {}) {
  const { images = [] } = await lire(article.link).catch(() => ({ images: [] }));
  const choix = images.find((x) => !x.ia && x.credit?.replace(/^©\s*/, '').trim() && nomImage(x.src) !== nomImage(article.image));
  if (!choix) return null;
  try {
    const src = await charger(choix.src, { titre: article.title });
    if (src.width < 800) return null;
    // photo en haut (centre imposé à 0) : sur la slide 3, le texte occupe le bas
    return { photo: await cadrer(src, { ...SLIDE, photoCenter: 0 }), credit: choix.credit, legende: choix.legende };
  } catch {
    return null;
  }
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

// `seule` : la photo seule (16/12/2026), un post à part entière qui porte la légende, hors carrousel
export async function creerImage(graph, url, userTags, altText, log = console.error, { seule = false, caption } = {}) {
  const base = seule ? { caption } : { carouselItem: true };
  const trace = { poses: userTags.map((u) => u.username), refuses: [], incertains: [] };
  try {
    return { id: await graph.createImage(url, { ...base, userTags, altText }), trace };
  } catch (err) {
    if (!userTags.length || !(err instanceof GraphError) || sousRestriction(err)) throw err;
    // Témoin sans tag : s'il échoue aussi, la cause n'est pas un tag — l'erreur d'origine remonte, rien n'est noté
    let temoin;
    try {
      temoin = await graph.createImage(url, { ...base, altText });
    } catch {
      throw err;
    }
    log(`   Mentions refusées ensemble : ${raisonPublique(err)} — essai une par une`);
    const bons = [];
    for (const u of userTags) {
      try {
        await graph.createImage(url, { ...base, userTags: [u], altText });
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
      const id = await graph.createImage(url, { ...base, userTags: places, altText });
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
    // plus de 3 invités refusés : l'API n'en accepte peut-être que 3, nouvel essai avec les 3 premiers
    if (collaborators.length > 3) {
      log(`   ${collaborators.length} invitations refusées : ${err.message} — essai avec 3`);
      return creerCarrousel(graph, children, caption, { locationId, collaborators: collaborators.slice(0, 3) }, log);
    }
    if (collaborators.length) {
      log(`   Collaboration abandonnée : ${err.message}`);
      return creerCarrousel(graph, children, caption, { locationId }, log);
    }
    if (!locationId) throw err;
    log(`   Lieu abandonné : ${err.message}`);
    return { id: await graph.createCarousel(children, caption), collaborateurs: [] };
  }
}

// Reel (14/12/2026) : la vidéo déjà en ligne, sa miniature, les tags que Meta vient d'accepter sur la 1ʳᵉ image,
// trois invités au plus, le lieu. Meta refuse ? On retire les invitations, puis le lieu, puis les tags.
// Rend { mediaId, collaborateurs, poses } ou null : le carrousel part alors à sa place, dans le même passage.
// Une limite, une restriction, un jeton refusé remontent tels quels. Réponse douteuse au moment de publier :
// le conteneur dit si le Reel est sorti quand même (reelSorti) ; il ne faut jamais publier deux fois.
export const REEL_INVITES_MAX = 3;

// Meta a répondu par une erreur douteuse à la publication : le Reel est-il sorti quand même ?
// Rend son identifiant, null s'il n'est pas sorti ; publié mais introuvable : on bloque, pas de carrousel par-dessus.
async function reelSorti(graph, conteneur, { depuis, attentes = [0, 5000, 15000], log }) {
  let publie = false;
  for (const ms of attentes) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    const etat = await graph.etatConteneur(conteneur).catch(() => null);
    if (etat !== 'PUBLISHED') continue;
    publie = true;
    const posts = await graph.derniersPosts(5).catch(() => []);
    const reel = posts.find((p) => p.media_product_type === 'REELS' && Date.parse(p.timestamp) >= depuis - 60e3);
    if (reel) { log('   Reel sorti malgré une réponse en erreur de Meta'); return reel.id; }
  }
  if (publie) throw Object.assign(new Error('Reel publié chez Instagram mais introuvable par l’API'), { reelIntrouvable: true });
  return null;
}
export async function publierReel(graph, { videoUrl, coverUrl, caption, userTags = [], collaborators = [], locationId = null }, { log = console.error, attente = { interval: 5000, tries: 36 }, limiteMs = 6 * 60e3, doute, maintenant = () => Date.now() } = {}) {
  const invites = collaborators.slice(0, REEL_INVITES_MAX);
  const variantes = [
    { userTags, collaborators: invites, locationId },
    ...(invites.length ? [{ userTags, collaborators: [], locationId }] : []),
    ...(locationId ? [{ userTags, collaborators: [], locationId: null }] : []),
    ...(userTags.length ? [{ userTags: [], collaborators: [], locationId: null }] : []),
  ];
  const debut = maintenant();
  for (const [i, v] of variantes.entries()) {
    if (maintenant() - debut > limiteMs) { log('   Reel : trop long à préparer chez Meta'); return null; }
    const suite = i + 1 < variantes.length ? ' — nouvel essai allégé' : '';
    let id;
    try {
      id = await graph.createReel(videoUrl, caption, { coverUrl, ...v });
    } catch (err) {
      if (sousRestriction(err)) throw err;
      // panne (réseau, réponse illisible) : rien n'est créé, le carrousel suit son cours
      if (!(err instanceof GraphError) || panneReseau(err)) { log(`   Reel : ${raisonPublique(err)}`); return null; }
      log(`   Reel refusé : ${raisonPublique(err)}${suite}`);
      continue;
    }
    try {
      await graph.waitFinished(id, attente);
    } catch (err) {
      if (sousRestriction(err)) throw err;
      // vidéo en erreur ou pas prête chez Meta : ni un tag ni une invitation n'y sont pour rien, on n'en crée pas d'autre
      log(`   Reel : ${raisonPublique(err)}`);
      return null;
    }
    try {
      const mediaId = await graph.publish(id);
      return { mediaId, collaborateurs: v.collaborators, poses: v.userTags.map((u) => u.username), lieu: Boolean(v.locationId) };
    } catch (err) {
      if (err?.code === 9007 || err?.subcode === 2207027) { log(`   Reel pas publiable chez Meta : ${raisonPublique(err)}`); return null; }
      // Seul un refus net de Meta permet un nouvel essai allégé. Limite, panne, réponse douteuse : on ne sait pas
      // si le Reel est sorti, l'erreur remonte et rien d'autre n'est publié dans ce passage.
      if (!refusCertain(err) || panneReseau(err)) {
        if (sousRestriction(err)) throw err;
        const sorti = await reelSorti(graph, id, { depuis: debut, attentes: doute, log });
        if (!sorti) throw err;
        return { mediaId: sorti, collaborateurs: v.collaborators, poses: v.userTags.map((u) => u.username), lieu: Boolean(v.locationId) };
      }
      log(`   Reel refusé à la publication : ${raisonPublique(err)}${suite}`);
    }
  }
  return null;
}

// Carrousel Instagram, ou Reel quand sa vidéo est prête
export async function publish(pkg, { channel }) {
  const graph = createGraph({ userId: process.env.IG_USER_ID, token: process.env.IG_TOKEN, version: process.env.GRAPH_VERSION });
  const { usage } = await graph.publishingLimit();
  if (usage >= channel.maxPer24h) throw new DeferError(`quota atteint : ${usage} publications sur 24 h`);

  // les images du carrousel (2 ou 3) ; la story reste déposée sur le site
  const images = (await stage(pkg)).filter((u) => !/-story\.jpg$/.test(u));
  // mentions posées sur la 1ʳᵉ image (invisibles dans le texte), lieu porté par le carrousel
  const comptes = (pkg.dossier.comptes?.instagram ?? []).slice(0, MAX_TAGS);
  // répartition régulière : 1 tag au centre, 2 aux quarts, 3 aux sixièmes — jamais hors du cadre
  // deux rangées au-delà de six, pour que les tags ne se chevauchent pas
  const parRang = Math.ceil(comptes.length / (comptes.length > 6 ? 2 : 1)) || 1;
  const userTags = comptes.map((c, i) => ({ username: c.handle, x: ((i % parRang) + 0.5) / parRang, y: i < parRang ? 0.9 : 0.8 }));
  const lieu = pkg.dossier.lieu ?? null;
  if (userTags.length) console.log(`   Mentions : ${comptes.map((c) => `@${c.handle}`).join(' ')}`);
  const invites = collaborateurs(comptes);
  if (invites.length) console.log(`   Collaboration proposée : ${invites.map((h) => `@${h}`).join(' ')}`);
  if (lieu) console.log(`   Lieu : ${lieu.nom} (${lieu.niveau})`);

  // la 1ʳᵉ image porte la description du sujet ; la 2ᵉ n'est que du texte, son texte alternatif est ce texte
  const alts = pkg.alts ?? [pkg.dossier.visuel?.texte_alternatif ?? '', pkg.dossier.visuel?.description ?? ''];
  // trace des tags (03/12/2026) : qui, pourquoi (échelon, rôle, preuve), et ce que Meta a accepté
  const detail = (h) => {
    const c = comptes.find((x) => x.handle === h) ?? {};
    return { handle: h, nom: c.nom ?? '', echelon: c.echelon ?? null, role: c.role ?? null, preuve: c.preuve ?? null, abonnes: c.abonnes ?? null, ...(c.recherche ? { recherche: true } : {}) };
  };
  const traceDe = (t) => ({ poses: t.poses.map(detail), refuses: t.refuses.map((r) => ({ ...detail(r.handle), raison: r.raison })), incertains: (t.incertains ?? []).map((r) => ({ ...detail(r.handle), raison: r.raison })) });
  const children = [];
  let tags = { poses: [], refuses: [] };
  // une seule image : la photo seule (16/12/2026), publiée sans carrousel ; ni invitation ni lieu
  const seule = images.length === 1;
  for (const [i, url] of images.entries()) {
    const { id: enfant, trace } = await creerImage(graph, url, i === 0 ? userTags : [], alts[i], console.error, seule ? { seule, caption: pkg.caption } : {});
    if (i === 0) tags = trace;
    children.push(enfant);
    // Reel : tenté dès que les tags sont triés sur la 1ʳᵉ image ; refusé, le carrousel continue
    if (i === 0 && pkg.reel?.videoUrl) {
      const acceptes = userTags.filter((u) => tags.poses.includes(u.username));
      let reel;
      try {
        reel = await publierReel(graph, { videoUrl: pkg.reel.videoUrl, coverUrl: pkg.reel.coverUrl, caption: pkg.caption, userTags: acceptes, collaborators: invites.filter((h) => tags.poses.includes(h)), locationId: lieu?.id ?? null });
      } catch (err) {
        // l'échec vient de l'essai du Reel : le passage le note, l'article repartira en carrousel
        // sorti mais introuvable : l'article est bloqué, aucun carrousel ne part par-dessus
        if (err?.reelIntrouvable) throw Object.assign(new GuardError(pkg.article, [`${err.message} : rien d’autre n’est publié pour cet article. Le Reel est à vérifier sur le compte.`]), { reelTente: true });
        if (err && typeof err === 'object') err.reelTente = true;
        throw err;
      }
      if (reel) {
        console.log(`   Reel publié${reel.collaborateurs.length ? ` · invités : ${reel.collaborateurs.map((h) => `@${h}`).join(' ')}` : ''}`);
        const lien = await graph.permalink(reel.mediaId).catch(() => null);
        // tags acceptés sur l'image mais retirés pour faire passer le Reel : notés incertains, jamais contre le compte
        const retires = tags.poses.filter((h) => !reel.poses.includes(h)).map((h) => ({ handle: h, raison: 'retiré pour publier le Reel' }));
        return { mediaId: reel.mediaId, lien, collaborateurs: reel.collaborateurs, format: 'reel', reel: traceReel(pkg.reel, tags.poses), tags: traceDe({ poses: reel.poses, refuses: tags.refuses, incertains: [...(tags.incertains ?? []), ...retires] }) };
      }
      console.error('   Reel non publié : le carrousel part à sa place');
    }
  }
  for (const child of children) await graph.waitFinished(child);
  if (seule) {
    let mediaId;
    try {
      mediaId = await graph.publish(children[0]);
    } catch (err) {
      if (err.code === 9007 || err.subcode === 2207027) throw new DeferError(`Instagram n’a pas fini de préparer la photo (${err.message})`);
      throw err;
    }
    console.error('   Photo seule publiée (pas de « L’essentiel »)');
    const lien = await graph.permalink(mediaId).catch(() => null);
    return { mediaId, lien, collaborateurs: [], tags: traceDe(tags), photoSeule: true };
  }
  // seulement un compte dont le tag est passé
  const invitables = invites.filter((h) => tags.poses.includes(h));
  // Des invitations refusées seulement à la préparation ou à la publication (pas à la création) ne
  // doivent pas faire perdre le post : nouvel essai avec 3 invités, puis sans (les images servent encore).
  const essais = [invitables, invitables.slice(0, 3), []].filter((l, i, t) => i === 0 || l.length < t[i - 1].length);
  let mediaId;
  let proposes = [];
  for (const [i, collaborators] of essais.entries()) {
    const cree = await creerCarrousel(graph, children, pkg.caption, { locationId: lieu?.id ?? null, collaborators });
    proposes = cree.collaborateurs;
    try {
      await graph.waitFinished(cree.id);
      mediaId = await graph.publish(cree.id);
      break;
    } catch (err) {
      // Si Meta n'est toujours pas prêt après les reprises, l'article n'y est pour rien : on reporte
      // sans consommer d'essai, comme pour le quota. Trois échecs auraient abandonné la publication.
      if (err.code === 9007 || err.subcode === 2207027) throw new DeferError(`Instagram n’a pas fini de préparer le carrousel (${err.message})`);
      if (!proposes.length || i === essais.length - 1 || sousRestriction(err) || !(err instanceof GraphError)) throw err;
      console.error(`   Carrousel refusé avec ${proposes.length} invitations : ${raisonPublique(err)} — nouvel essai`);
    }
  }
  // permalien pour l'avis Telegram : un échec ici ne doit rien casser, le post est déjà en ligne
  const lien = await graph.permalink(mediaId).catch(() => null);

  // story : plus de message ici depuis le 03/12/2026 (src/channels/stories.mjs)
  return { mediaId, lien, collaborateurs: proposes, tags: traceDe(tags) };
}
