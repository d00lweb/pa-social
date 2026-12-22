import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { DossierSchema } from './schema.mjs';
import { enregistrer } from './couts.mjs';

let client;

// Bloc gardé en cache 5 minutes : relu à 5 % du prix d'entrée sur Opus 5.5
const enCache = (text) => ({ type: 'text', text, cache_control: { type: 'ephemeral' } });

// Requête au rédacteur (20/12/2026). La consigne et l'article sont mis en cache, les corrections
// envoyées à part : un essai refusé ne repaie plus les ~17 000 jetons déjà lus.
export function requete({ system, payload, model, effort, schema = DossierSchema }) {
  const { corrections, ...article } = payload;
  const content = [enCache(JSON.stringify(article, null, 1))];
  if (corrections) content.push({ type: 'text', text: JSON.stringify({ corrections }, null, 1) });
  return {
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [enCache(system)],
    output_config: { effort, format: zodOutputFormat(schema) },
    messages: [{ role: 'user', content }],
  };
}

// Ce qu'une réponse contient d'utilisable : l'objet validé, ou null quand la sortie est à redemander.
// Depuis les modèles 5.6, une sortie contrainte peut s'arrêter sans tenir le schéma : statut 200, arrêt
// « schema_enforcement_failed », JSON absent ou inachevé. Le JSON se lit dans le dernier bloc de texte.
export function lireSortie(response, schema) {
  if (response.stop_reason === 'refusal') throw new Error('refus du modèle');
  if (response.stop_reason === 'max_tokens') throw new Error('réponse tronquée');
  if (response.stop_reason === 'schema_enforcement_failed') return null;
  const text = (response.content ?? []).filter((b) => b.type === 'text').at(-1)?.text ?? '';
  let brut;
  try {
    brut = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(brut);
  if (!parsed.success) throw new Error(`JSON hors schéma : ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' ; ')}`);
  return parsed.data;
}

// Une sortie illisible est redemandée une fois, pas plus : chaque essai est facturé
export const ESSAIS_SORTIE = 2;

// Un appel Claude : sortie JSON contrainte par le schéma (dossier, ou seuls champs du carrousel), repli serveur automatique en cas de refus.
// `envoyer` et `compter` remplacent l’appel et le relevé des coûts dans les tests.
export async function askEditor({ system, payload, model, effort, quoi = 'dossier', schema = DossierSchema, envoyer = null, compter = enregistrer }) {
  if (!envoyer) client ??= new Anthropic();
  const appel = envoyer ?? ((r) => client.beta.messages.create(r));
  const arrets = [];
  for (let essai = 1; ; essai++) {
    const response = await appel(requete({ system, payload, model, effort, schema }));

    // tout appel est compté, réussi ou non : c'est facturé dans les deux cas
    await compter({ modele: response.model, usage: response.usage, quoi });

    const dossier = lireSortie(response, schema);
    // `essais` : nombre d'appels faits pour cette sortie, pour le journal
    if (dossier) return { dossier, usage: response.usage, model: response.model, essais: essai };
    arrets.push(response.stop_reason ?? 'inconnu');
    if (essai >= ESSAIS_SORTIE) throw new Error(`sortie hors schéma, deux fois de suite (${arrets.join(', ')})`);
  }
}
