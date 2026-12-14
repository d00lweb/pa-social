import sharp from 'sharp';
import { z } from 'zod';
import { createHash } from 'node:crypto';

// L'indispensable d'une photo, repéré par l'IA : ce que le cadrage ne coupe jamais (03/12/2026).
// La carte de détail seule coupait la tête de la girafe pour garder les taches du cou.
// Une photo n'est regardée qu'une fois : réponse gardée dans state/cadrages.json.
export const MODELE_SUJET = 'claude-sonnet-5-5'; // boîtes identiques à Opus 5.5 sur 5 photos, deux fois moins cher
const FICHIER = 'cadrages.json';
const GARDES = 400; // photos retenues
const LARGEUR_ENVOI = 1024;

// Coordonnées en pixels de l'image envoyée : bien plus justes que des millièmes (essai du 03/12/2026 :
// en millièmes, la boîte de la vétérinaire tombait sur le cheval ; en pixels, sur son visage)
// « genre » (14/12/2026) : seuls un visage ou une tête d'animal valent un cadre élargi sur fond flouté ;
// un pont gardé entier laissait la moitié du visuel dans le flou
export const SujetSchema = z.object({ quoi: z.string(), genre: z.enum(['visage', 'animal', 'objet']), x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });

const CONSIGNE = (w, h) => [
  `Photo de presse de ${w} × ${h} pixels, à recadrer pour les réseaux sociaux.`,
  'Donne, en pixels de cette image, le rectangle le plus serré qui contient ce qu’on ne doit jamais couper :',
  'les visages (de face ou de profil, la tête entière), la tête entière d’un animal (du bout du museau, du bec ou des naseaux jusqu’aux oreilles ou aux cornes),',
  'ou, sans visage ni animal, l’objet ou le bâtiment principal. Pas toute la scène : seulement l’indispensable.',
  '« quoi » : ce que contient le rectangle, en quelques mots.',
  '« genre » : « visage » si le rectangle entoure un ou plusieurs visages, « animal » s’il entoure la tête d’un animal vivant, « objet » dans tous les autres cas (objet, aliment, produit, bâtiment, pont, paysage, foule vue de loin).',
].join(' ');

const cle = (url) => createHash('sha1').update(String(url).split('?')[0]).digest('hex').slice(0, 16);

// Boîte en fractions de l'image (x0 < x1, y0 < y1, au moins 2 % de côté), sinon null
// `vivant` : visage ou tête d'animal ; une réponse d'avant le 14/12/2026, sans genre, se lit dans sa description
export function normaliser(r) {
  if (!r || r.vide || !(r.w > 0) || !(r.h > 0)) return null;
  const f = (v, t) => Math.max(0, Math.min(1, Number(v) / t));
  const [x0, x1] = [f(r.x0, r.w), f(r.x1, r.w)].sort((a, b) => a - b);
  const [y0, y1] = [f(r.y0, r.h), f(r.y1, r.h)].sort((a, b) => a - b);
  if (!(x1 - x0 >= 0.02 && y1 - y0 >= 0.02)) return null;
  const vivant = r.genre ? r.genre !== 'objet' : /visage|tête|tete/i.test(String(r.quoi ?? ''));
  return { sujet: String(r.quoi ?? '').slice(0, 80), vivant, x0, y0, x1, y1 };
}

let client;
export async function demanderSujet(buffer) {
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
      { type: 'text', text: CONSIGNE(info.width, info.height) },
    ] }],
  }, { timeout: 20_000, maxRetries: 1 }); // jamais plus d'une minute de retard sur une publication
  await enregistrer({ modele: response.model, usage: response.usage, quoi: 'cadrage' });
  // réponse payée mais inutilisable : gardée comme telle, la photo n'est pas redemandée
  if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') return { vide: true, raison: response.stop_reason };
  try {
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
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
      if (connus[k]) return normaliser(connus[k]);
      let r;
      try {
        r = await demander(src.buffer);
      } catch (e) {
        // panne : carte de détail pour tout ce passage, nouvel essai au passage suivant
        log(`   Cadrage : indispensable non repéré (${e.message}), carte de détail seule`);
        return null;
      }
      const sujet = normaliser(r);
      try {
        const tous = { ...(await lireSur()), [k]: { ...(sujet ? r : { vide: true, raison: r?.raison ?? 'boîte incohérente' }), url: String(src.url).split('?')[0], at: new Date().toISOString() } };
        const garde = Object.entries(tous).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, GARDES);
        await ecrire(Object.fromEntries(garde));
      } catch (e) {
        log(`   Cadrage : réponse non gardée (${e.message})`);
      }
      log(sujet ? `   Cadrage : « ${sujet.sujet} » repéré par l'IA, gardé entier` : '   Cadrage : réponse de l’IA inutilisable, carte de détail seule');
      return sujet;
    })());
  }
  return enCours.get(k);
}
