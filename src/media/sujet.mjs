import sharp from 'sharp';
import { z } from 'zod';
import { createHash } from 'node:crypto';

// L'indispensable d'une photo, repéré par l'IA : ce que le cadrage ne coupe jamais (03/12/2026).
// La carte de détail seule coupait la tête de la girafe pour garder les taches du cou.
// Une photo n'est regardée qu'une fois : réponse gardée dans state/cadrages.json.
export const MODELE_SUJET = 'claude-sonnet-5-5'; // boîtes identiques à Opus 5.5 sur 5 photos, deux fois moins cher
const FICHIER = 'cadrages.json';
const GARDES = 400; // photos retenues
const AVEC_TITRE = 2; // réponse écrite avec le titre de l'article (15/12/2026)
const LARGEUR_ENVOI = 1024;

// Coordonnées en pixels de l'image envoyée : bien plus justes que des millièmes (essai du 03/12/2026 :
// en millièmes, la boîte de la vétérinaire tombait sur le cheval ; en pixels, sur son visage)
// « genre » (14/12/2026) : seuls un visage ou une tête d'animal valent un cadre élargi sur fond flouté ;
// un pont gardé entier laissait la moitié du visuel dans le flou
// « avec » (15/12/2026) : ce dont parle l'article, vu ailleurs sur la photo. L'éleveuse d'autruches était cadrée
// seule, à côté d'une autruche sans tête, quand une autre se voyait en entier de l'autre côté.
// Champs à plat (toujours rendus, vides ou à 0 sans second rectangle) : la forme la plus simple pour la sortie structurée
export const SujetSchema = z.object({
  quoi: z.string(), genre: z.enum(['visage', 'animal', 'objet']), x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number(),
  avecQuoi: z.string(), avecGenre: z.enum(['aucun', 'animal', 'objet']), ax0: z.number(), ay0: z.number(), ax1: z.number(), ay1: z.number(),
});

export const consigne = (w, h, titre = '') => [
  `Photo de presse de ${w} × ${h} pixels, à recadrer pour les réseaux sociaux.`,
  'Donne, en pixels de cette image, le rectangle le plus serré qui contient ce qu’on ne doit jamais couper :',
  'les visages (de face ou de profil, la tête entière), la tête entière d’un animal (du bout du museau, du bec ou des naseaux jusqu’aux oreilles ou aux cornes),',
  'ou, sans visage ni animal, l’objet ou le bâtiment principal. Pas toute la scène : seulement l’indispensable.',
  '« quoi » : ce que contient le rectangle, en quelques mots.',
  '« genre » : « visage » si le rectangle entoure un ou plusieurs visages, « animal » s’il entoure la tête d’un animal vivant, « objet » dans tous les autres cas (objet, aliment, produit, bâtiment, pont, paysage, foule vue de loin).',
  titre
    ? `Second rectangle, « avec », à chercher seulement après avoir choisi le premier comme si tu ne savais rien de l’article : la photo illustre l’article « ${titre} ». Si ce dont parle cet article (un animal, un objet, un produit, un plat) se voit sur la photo en dehors du premier rectangle, donne aussi son rectangle le plus serré dans ax0, ay0, ax1, ay1, dis ce que c’est dans « avecQuoi » et son genre dans « avecGenre » (« animal » ou « objet ») : pour un animal, la tête entière de celui qu’on voit le mieux, jamais un animal de dos, caché ou coupé par le bord. Sinon, « avecQuoi » vide, « avecGenre » à « aucun » et les quatre nombres à 0.`
    : '« avecQuoi » vide, « avecGenre » à « aucun » et ax0, ay0, ax1, ay1 à 0.',
].join(' ');

const cle = (url) => createHash('sha1').update(String(url).split('?')[0]).digest('hex').slice(0, 16);

// Boîte en fractions de l'image (x0 < x1, y0 < y1, au moins 2 % de côté), sinon null
// `vivant` : visage ou tête d'animal ; une réponse d'avant le 14/12/2026, sans genre, se lit dans sa description
export function normaliser(r) {
  if (!r || r.vide || !(r.w > 0) || !(r.h > 0)) return null;
  const f = (v, t) => Math.max(0, Math.min(1, Number(v) / t));
  const cadre = (a0, b0, a1, b1) => {
    const [x0, x1] = [f(a0, r.w), f(a1, r.w)].sort((a, b) => a - b);
    const [y0, y1] = [f(b0, r.h), f(b1, r.h)].sort((a, b) => a - b);
    return x1 - x0 >= 0.02 && y1 - y0 >= 0.02 ? { x0, y0, x1, y1 } : null;
  };
  const boite = cadre(r.x0, r.y0, r.x1, r.y1);
  if (!boite) return null;
  const vivant = r.genre ? r.genre !== 'objet' : /visage|tête|tete/i.test(String(r.quoi ?? ''));
  // le sujet de l'article, vu ailleurs sur la photo ; absent des réponses gardées d'avant le 15/12/2026
  const avec = String(r.avecQuoi ?? '').trim() ? cadre(r.ax0, r.ay0, r.ax1, r.ay1) : null;
  return { sujet: String(r.quoi ?? '').slice(0, 80), vivant, ...boite, ...(avec ? { avec: { sujet: String(r.avecQuoi).trim().slice(0, 80), vivant: r.avecGenre === 'animal', ...avec } } : {}) };
}

let client;
export async function demanderSujet(buffer, { titre = '' } = {}) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
  const { enregistrer } = await import('../brain/couts.mjs');
  client ??= new Anthropic();
  const { data: image, info } = await sharp(buffer).resize({ width: LARGEUR_ENVOI, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  const response = await client.beta.messages.create({
    model: MODELE_SUJET,
    max_tokens: 4000,
    output_config: { effort: 'low', format: zodOutputFormat(SujetSchema) },
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image.toString('base64') } },
      { type: 'text', text: consigne(info.width, info.height, String(titre ?? '').trim().slice(0, 200)) },
    ] }],
  }, { timeout: 20_000, maxRetries: 1 }); // jamais plus d'une minute de retard sur une publication
  await enregistrer({ modele: response.model, usage: response.usage, quoi: 'cadrage' });
  // réponse payée mais inutilisable : gardée comme telle, la photo n'est pas redemandée
  // « schema_enforcement_failed » (modèles 5.6) : sortie hors schéma, statut 200
  if (['refusal', 'max_tokens', 'schema_enforcement_failed'].includes(response.stop_reason)) return { vide: true, raison: response.stop_reason };
  try {
    const text = response.content.filter((b) => b.type === 'text').at(-1)?.text ?? '';
    return { ...SujetSchema.parse(JSON.parse(text)), w: info.width, h: info.height };
  } catch {
    return { vide: true, raison: 'réponse illisible' };
  }
}

// Indispensable d'une photo chargée par loadSource (qui porte son adresse) ; null sans adresse, sans clé
// ou en cas d'échec : le cadrage retombe alors sur la seule carte de détail.
const enCours = new Map();
export function sujetDe(src, { demander = demanderSujet, charger, enregistrer, log = console.log } = {}) {
  if (!src?.url) return Promise.resolve(null);
  if (demander === demanderSujet && !process.env.ANTHROPIC_API_KEY) return Promise.resolve(null);
  const k = cle(src.url);
  if (!enCours.has(k)) {
    enCours.set(k, (async () => {
      const state = await import('../core/state.mjs');
      const lire = charger ?? (() => state.loadJson(FICHIER, {}));
      const ecrire = enregistrer ?? ((v) => state.saveJson(FICHIER, v));
      // un fichier illisible vaut un fichier vide
      const lireSur = async () => { try { const v = await lire(); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
      const connus = await lireSur();
      const titre = String(src.titre ?? '').trim();
      // réponse d'avant le 15/12/2026, écrite sans le titre de l'article : redemandée une fois avec lui
      if (connus[k] && (connus[k].v >= AVEC_TITRE || !titre)) return normaliser(connus[k]);
      let r;
      try {
        r = await demander(src.buffer, { titre });
      } catch (e) {
        // panne : l'ancienne réponse s'il y en a une, sinon la carte de détail ; nouvel essai au passage suivant
        log(`   Cadrage : indispensable non repéré (${e.message})${connus[k] ? ', ancienne réponse' : ', carte de détail seule'}`);
        return connus[k] ? normaliser(connus[k]) : null;
      }
      const sujet = normaliser(r);
      if (!sujet && connus[k]) {
        log('   Cadrage : nouvelle réponse inutilisable, ancienne réponse gardée');
        return normaliser(connus[k]);
      }
      try {
        const tous = { ...(await lireSur()), [k]: { ...(sujet ? r : { vide: true, raison: r?.raison ?? 'boîte incohérente' }), ...(titre ? { v: AVEC_TITRE } : {}), url: String(src.url).split('?')[0], at: new Date().toISOString() } };
        const garde = Object.entries(tous).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, GARDES);
        await ecrire(Object.fromEntries(garde));
      } catch (e) {
        log(`   Cadrage : réponse non gardée (${e.message})`);
      }
      log(sujet ? `   Cadrage : « ${sujet.sujet} »${sujet.avec ? ` et « ${sujet.avec.sujet} »` : ''} repéré par l'IA` : '   Cadrage : réponse de l’IA inutilisable, carte de détail seule');
      return sujet;
    })());
  }
  return enCours.get(k);
}
