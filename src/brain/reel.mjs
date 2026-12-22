// Le plan d'un Reel (14/12/2026) : les photos de l'article, les textes de la vidéo et de la miniature.
// Un Reel ne se fait que pour un article d'au moins 3 photos créditées (l'en-tête et 2 du corps), écrit par le
// rédacteur, hors drame et hors affaire pénale. Les textes sont demandés à part (un appel par Reel, un par jour
// au plus) : le rédacteur voit les photos, accorde une info à chacune et choisit celle de la miniature.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import { fromRoot } from '../core/config.mjs';
import { lireArticle, creditUne } from '../sources/article.mjs';
import { loadSource } from '../media/crop.mjs';
import { sujetDe } from '../media/sujet.mjs';
import { deuxLignes } from '../media/accroche.mjs';
import { frenchTypography } from './editorial.mjs';
import { fold, placeNames } from './geo.mjs';
import { estDepartement, departementDeZone } from './lieux.mjs';
import { numbers, properNames } from './guards.mjs';

// Réglages : un fichier absent ou mal écrit coupe les Reels, il ne casse jamais le passage. Les règles de la
// rédaction (3 photos au moins, 5 plans et 25 s au plus) ne se dépassent pas par un réglage.
const DEFAUT = { actif: false, parJour: 1, photosMin: 3, plansMax: 5, dureeMax: 25, largeurMin: 1000, garderJours: 5, appelsParJour: 4, ecartes: [] };
// Articles que la rédaction ne veut pas en Reel (« ecartes » : adresse ou guid) : leur carrousel part comme d'habitude
const sansBarre = (s) => String(s ?? '').trim().replace(/\/+$/, '');
const adressesEcartees = (liste) => (Array.isArray(liste) ? liste : []).map((x) => (typeof x === 'string' ? x : x?.adresse)).filter((x) => typeof x === 'string').map(sansBarre).filter(Boolean);
export function lireReglages(texte) {
  try {
    const r = { ...DEFAUT, ...JSON.parse(texte) };
    const entre = (v, min, max, d) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : d);
    return { ...r, actif: r.actif === true, ecartes: adressesEcartees(r.ecartes), parJour: entre(r.parJour, 0, 3, 1), photosMin: entre(r.photosMin, 3, 8, 3), plansMax: entre(r.plansMax, 3, 5, 5), dureeMax: entre(r.dureeMax, 15, 25, 25), appelsParJour: entre(r.appelsParJour, 1, 8, 4) };
  } catch (e) {
    console.error(`config/reels.json illisible (${e.message}) : Reels coupés`);
    return { ...DEFAUT };
  }
}
const lireFichier = () => { try { return readFileSync(fromRoot('config/reels.json'), 'utf8'); } catch { return ''; } };
export const REELS = lireReglages(lireFichier());
export const reelEcarte = (article, liste = REELS.ecartes ?? []) => { const cles = new Set(liste.map(sansBarre)); return cles.has(sansBarre(article?.link)) || cles.has(sansBarre(article?.guid)); };
const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));
const consigne = () => readFileSync(fromRoot('prompts/reel.md'), 'utf8');

export const PLAN_V = 1;
export const LIMITES = { gros: 16, texte: 62, accroche: 36, accrocheMin: 8, suite: 44, lieu: 28 };
const CANDIDATES_MAX = 5; // photos du corps montrées au rédacteur
const ESSAIS = 3;
const signes = (s) => [...String(s ?? '')].length;
const EMOJI = /\p{Extended_Pictographic}/u;

export const ReelSchema = z.object({
  ambiance: z.enum(['calme', 'entrainant', 'grave']),
  photos: z.array(z.number()),
  infos: z.array(z.object({ gros: z.string(), texte: z.string() })),
  miniature: z.object({ photo: z.number(), accroche: z.string(), surlignage: z.string(), suite: z.string() }),
});

// Le fichier d'une image, sans sa taille ni ses suffixes : deux adresses de la même photo se reconnaissent
export const nomImage = (u) => String(u ?? '').split('?')[0].split('/').pop().replace(/\.(jpe?g|png|webp)(\.webp)?$/i, '')
  .replace(/-\d+x\d+$/, '').replace(/-(scaled|rotated)$/, '').replace(/-e\d+$/, '');
// l'original plutôt qu'une version réduite (« photo-1024x683.jpg » → « photo.jpg »)
const original = (u) => String(u ?? '').replace(/-\d+x\d+(\.(?:jpe?g|png|webp))$/i, '$1');

// Ce qu'un dossier interdit d'emblée ; null si rien ne s'oppose
export function refusDossier(dossier) {
  if (!dossier || dossier.source !== 'ia') return 'dossier de secours (pas de rédacteur)';
  if (dossier.sensible || (dossier.tags?.ton ?? 'normal') !== 'normal') return 'sujet sensible : pas de vidéo en musique';
  if (!dossier.visuel?.titre?.trim()) return 'pas de titre';
  return null;
}

// Les photos utilisables : l'en-tête, puis celles du corps (créditées, pas faites par IA, assez grandes, sans doublon)
export async function photosDuReel(article, { lire = lireArticle, charger = loadSource, credit = creditUne } = {}) {
  if (!article?.image) return { ok: false, raison: 'pas de photo d’en-tête' };
  const creditEntete = await credit(article.link).catch(() => '');
  if (/générée par IA/i.test(creditEntete)) return { ok: false, raison: 'photo d’en-tête générée par IA' };
  // site muet : on ne conclut pas « pas assez de photos », on réexaminera
  const page = await lire(article.link).catch(() => null);
  if (!page) return { ok: false, raison: 'article illisible pour l’instant', provisoire: true };
  const { images = [] } = page;
  const vus = new Set([nomImage(article.image)]);
  const retenues = [];
  for (const x of images) {
    const nom = nomImage(x.src);
    if (x.ia || !x.credit?.replace(/^©\s*/, '').trim() || vus.has(nom)) continue;
    vus.add(nom);
    retenues.push(x);
  }
  if (1 + retenues.length < REELS.photosMin) return { ok: false, raison: `${1 + retenues.length} photo(s) créditée(s), il en faut ${REELS.photosMin}` };
  const titre = { titre: article.title };
  const ouvrir = async (src) => charger(original(src), titre).catch(() => (original(src) === src ? null : charger(src, titre).catch(() => null)));
  const une = await ouvrir(article.image);
  if (!une) return { ok: false, raison: 'photo d’en-tête illisible pour l’instant', provisoire: true };
  const corps = [];
  for (const x of retenues) {
    if (corps.length >= CANDIDATES_MAX) break;
    const source = await ouvrir(x.src);
    if (source && source.width >= REELS.largeurMin) corps.push({ src: source.url ?? x.src, credit: x.credit, legende: x.legende ?? '', source });
  }
  if (1 + corps.length < REELS.photosMin) return { ok: false, raison: `${1 + corps.length} photo(s) assez grande(s), il en faut ${REELS.photosMin}` };
  return { ok: true, une: { src: une.url ?? article.image, credit: creditEntete, source: une }, corps };
}

// Le lieu de la pastille : la rubrique si c'est un lieu, sinon la commune, sinon le département
export function lieuDuReel(dossier) {
  const propre = (s) => String(s ?? '').trim();
  const rubrique = propre(dossier?.rubrique);
  const estLieu = (n) => Boolean(n) && (estDepartement(n) || Boolean(departementDeZone(n)) || placeNames().some((p) => fold(p) === fold(n)));
  const choix = [estLieu(rubrique) ? rubrique : '', propre(dossier?.commune ?? dossier?.lieuSource?.ville), propre(dossier?.lieuSource?.departement)];
  return choix.find((c) => c && signes(c) <= LIMITES.lieu) ?? '';
}

const typo = (s) => frenchTypography(String(s ?? '').replace(/'/g, '’')).replace(/\s+/g, ' ').trim();
const sansPoint = (s) => typo(s).replace(/(?<![.…])\.$/, '');
export function mettreEnForme(r) {
  return {
    ambiance: r.ambiance,
    photos: (r.photos ?? []).map(Number),
    infos: (r.infos ?? []).map((f) => ({ gros: typo(f.gros), texte: sansPoint(f.texte) })),
    miniature: { photo: Number(r.miniature?.photo), accroche: sansPoint(r.miniature?.accroche), surlignage: typo(r.miniature?.surlignage), suite: sansPoint(r.miniature?.suite) },
  };
}

// Problèmes d'une réponse du rédacteur ; liste vide = bonne à monter. nCorps : nombre de photos du corps proposées
export function controler(r, { source, nCorps, titre = '', nomsConnus = [], plansMax = REELS.plansMax }) {
  const p = [];
  const attendues = Math.min(plansMax - 2, nCorps);
  const photos = r.photos ?? [];
  if (photos.length !== attendues) p.push(`photos : ${attendues} photos du corps attendues (${photos.length})`);
  if (new Set(photos).size !== photos.length || photos.some((n) => !Number.isInteger(n) || n < 1 || n > nCorps)) p.push(`photos : numéros distincts entre 1 et ${nCorps}`);
  const infos = r.infos ?? [];
  if (infos.length !== 3) p.push(`infos : exactement 3 (${infos.length})`);
  for (const [i, f] of infos.entries()) {
    const quoi = `info ${i + 1}`;
    if (!f.gros || signes(f.gros) > LIMITES.gros) p.push(`${quoi} : « gros » de ${LIMITES.gros} caractères au plus`);
    if (!f.texte || signes(f.texte) > LIMITES.texte) p.push(`${quoi} : « texte » de 55 caractères au plus (${signes(f.texte)})`);
    if (EMOJI.test(`${f.gros}${f.texte}`) || /#|https?:/.test(`${f.gros}${f.texte}`)) p.push(`${quoi} : ni emoji, ni hashtag, ni lien`);
    // le texte ne redit pas le chiffre ou le mot affiché en gros
    const redit = numbers(f.gros).some((n) => numbers(f.texte).includes(n)) || (signes(f.gros) >= 4 && fold(f.texte).includes(fold(f.gros)));
    if (redit) p.push(`${quoi} : « texte » répète « ${f.gros} »`);
  }
  if (new Set(infos.map((f) => fold(f.gros))).size !== infos.length) p.push('infos : trois « gros » différents');
  const mi = r.miniature ?? {};
  if (!(mi.photo === 0 || photos.includes(mi.photo))) p.push('miniature : la photo 0 ou une photo de « photos »');
  if (signes(mi.accroche) < LIMITES.accrocheMin || signes(mi.accroche) > LIMITES.accroche) p.push(`miniature : accroche de ${LIMITES.accroche} caractères au plus (${signes(mi.accroche)})`);
  if (!mi.surlignage || !String(mi.accroche).includes(mi.surlignage)) p.push('miniature : le surlignage doit être copié exactement depuis l’accroche');
  else if (signes(mi.surlignage) > 20 || signes(mi.surlignage) < 3) p.push('miniature : surlignage de 3 à 20 caractères');
  // la miniature l'écrit en très gros : elle doit tenir en une ou deux lignes pleines (mesure de la police)
  else if (signes(mi.accroche) <= LIMITES.accroche && !deuxLignes(mi.accroche, mi.surlignage)) p.push(`miniature : « ${mi.accroche} » (surlignage « ${mi.surlignage} ») ne tient pas en très gros sur deux lignes. Il faut deux moitiés de longueur voisine, 10 à 16 caractères chacune (espaces compris), le surlignage entier dans une seule moitié, et une première moitié qui ne finit pas par un petit mot (« de », « à », « vos », « pour »). Exemples qui tiennent : « Jusqu’à 80 000 / palombes au filet », « Deux chiens / tombés en un mois », « Le banc d’Arguin / s’efface ». Écris une accroche plus courte, de 20 à 30 caractères, ou surligne un seul mot`);
  if (!mi.suite || signes(mi.suite) > LIMITES.suite) p.push(`miniature : suite de 42 caractères au plus (${signes(mi.suite)})`);
  if (/\?|saviez[- ]vous|découvrez|à ne pas manquer/i.test(`${mi.accroche} ${mi.suite}`)) p.push('miniature : ni question ni formule creuse');
  if (EMOJI.test(`${mi.accroche}${mi.suite}`) || /#|https?:/.test(`${mi.accroche}${mi.suite}`)) p.push('miniature : ni emoji, ni hashtag, ni lien');
  if (fold(mi.suite) === fold(mi.accroche)) p.push('miniature : la suite ne répète pas l’accroche');
  // anti-invention : chiffres et noms propres présents dans l'article
  const produits = [...infos.flatMap((f) => [f.gros, f.texte]), mi.accroche, mi.suite];
  const chiffres = new Set(numbers(`${source}\n${titre}`));
  for (const n of new Set(produits.flatMap(numbers))) if (!chiffres.has(n)) p.push(`chiffre absent de l’article : ${n}`);
  const src = fold(`${source}\n${titre}`);
  const permis = nomsConnus.map(fold);
  // avec ses accents : « Presipauté » pour « Présipauté » se verrait en gros
  const lettre = (s) => String(s ?? '').replace(/[’']/g, "'").toLowerCase();
  const exact = lettre(`${source}\n${titre}\n${nomsConnus.join('\n')}`);
  for (const nom of new Set(produits.flatMap(properNames))) {
    const f = fold(nom);
    if (!src.includes(f) && !permis.some((k) => k.includes(f))) p.push(`nom propre absent de l’article : ${nom}`);
    else if (!exact.includes(lettre(nom))) p.push(`nom propre écrit autrement que dans l’article (accents) : ${nom}`);
  }
  return [...new Set(p)];
}

// Un appel au rédacteur : l'article, les photos numérotées (texte puis image), sortie contrainte par le schéma
let client;
// effort « medium » (réglage) : ces textes s'affichent en très gros, une faute de français s'y voit
export async function demanderTextes({ payload, images, model = ed.model, effort = REELS.effort ?? ed.effort }) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
  const { enregistrer } = await import('./couts.mjs');
  client ??= new Anthropic();
  const content = [{ type: 'text', text: JSON.stringify(payload, null, 1) }];
  for (const [i, buffer] of images.entries()) {
    const jpeg = await sharp(buffer).resize({ width: 768, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    content.push({ type: 'text', text: `Photo ${i}${i === 0 ? ' (en-tête)' : ''} :` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } });
  }
  const response = await client.beta.messages.create({
    model,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: consigne(),
    output_config: { effort, format: zodOutputFormat(ReelSchema) },
    messages: [{ role: 'user', content }],
  }, { timeout: 60_000, maxRetries: 0 });
  await enregistrer({ modele: response.model, usage: response.usage, quoi: 'reel' });
  if (response.stop_reason === 'refusal') throw new Error('refus du modèle');
  if (response.stop_reason === 'max_tokens') throw new Error('réponse tronquée');
  // modèles 5.6 : sortie hors schéma, statut 200
  if (response.stop_reason === 'schema_enforcement_failed') throw new Error('sortie hors schéma');
  const text = response.content.filter((b) => b.type === 'text').at(-1)?.text ?? '';
  return ReelSchema.parse(JSON.parse(text));
}

export const empreinte = (plan) => createHash('sha1').update(JSON.stringify(plan)).digest('hex').slice(0, 12);

// Le plan complet d'un Reel pour un article : { plan } ou { non: raison }. Rien n'est rendu ici.
// essaisMax : ce qu'il reste du plafond d'appels du jour
export async function construireReel(article, dossier, { photos = photosDuReel, demander = demanderTextes, sujet = sujetDe, log = console.log, essaisMax = ESSAIS } = {}) {
  const refus = refusDossier(dossier);
  if (refus) return { non: refus };
  const p = await photos(article);
  if (!p.ok) return { non: p.raison, ...(p.provisoire ? { provisoire: true } : {}) };
  if (demander === demanderTextes && !process.env.ANTHROPIC_API_KEY) return { non: 'pas de clé pour le rédacteur', provisoire: true };

  const { texte: corpsTexte = '' } = await lireArticle(article.link).catch(() => ({ texte: '' }));
  const source = [article.title, article.description, corpsTexte, ...p.corps.map((x) => x.legende)].join('\n');
  const payload = {
    article: { titre: article.title, description: article.description, texte: corpsTexte },
    titre_video: dossier.visuel.titre,
    essentiel_du_carrousel: dossier.visuel.essentiel ?? [],
    photos: [{ numero: 0, role: 'en-tête', credit: p.une.credit }, ...p.corps.map((x, i) => ({ numero: i + 1, role: 'corps', legende: x.legende, credit: x.credit }))],
  };
  const images = [p.une.source.buffer, ...p.corps.map((x) => x.source.buffer)];
  const nomsConnus = [...(ed.knownNames ?? []), ...placeNames(), dossier.rubrique ?? ''];
  let textes = null;
  let corrections = null;
  let appels = 0;
  for (let essai = 1; essai <= Math.min(ESSAIS, essaisMax) && !textes; essai++) {
    let brut;
    appels += 1;
    try {
      brut = await demander({ payload: corrections ? { ...payload, corrections } : payload, images });
    } catch (e) {
      // panne du rédacteur : on retentera au passage suivant
      return { non: `rédacteur indisponible (${e.message})`, provisoire: true, appels };
    }
    const r = mettreEnForme(brut);
    const problemes = controler(r, { source, nCorps: p.corps.length, titre: dossier.visuel.titre, nomsConnus });
    if (!problemes.length) textes = r;
    else { log(`   Reel, essai ${essai} refusé : ${problemes.join(' | ')}`); corrections = problemes; }
  }
  if (!textes) return { non: 'textes du Reel refusés par les contrôles', appels };

  // photos du montage : l'en-tête, puis celles du corps dans l'ordre choisi ; boîte du sujet pour le cadrage
  const choisies = [p.une, ...textes.photos.map((n) => p.corps[n - 1])];
  const montees = [];
  for (const x of choisies) {
    const s = await Promise.resolve(sujet(x.source, { log })).catch(() => null);
    montees.push({ src: x.src, credit: x.credit || '', centre: s ? Math.round(((s.x0 + s.x1) / 2) * 1000) / 1000 : 0.5, boite: s ? [s.x0, s.y0, s.x1, s.y1].map((v) => Math.round(v * 1000) / 1000) : null });
  }
  const plan = {
    v: PLAN_V,
    lieu: lieuDuReel(dossier),
    titre: dossier.visuel.titre,
    surlignage: dossier.visuel.surlignage ?? '',
    sujet: dossier.visuel.sujet?.trim() || '',
    infos: textes.infos,
    photos: montees,
    miniature: { ...textes.miniature, photo: textes.miniature.photo === 0 ? 0 : 1 + textes.photos.indexOf(textes.miniature.photo) },
    ambiance: textes.ambiance,
  };
  return { plan, empreinte: empreinte(plan), appels };
}
