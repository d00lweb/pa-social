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

// Un appel Claude : sortie JSON contrainte par le schéma (dossier, ou seuls champs du carrousel), repli serveur automatique en cas de refus
export async function askEditor({ system, payload, model, effort, quoi = 'dossier', schema = DossierSchema }) {
  client ??= new Anthropic();
  const response = await client.beta.messages.create(requete({ system, payload, model, effort, schema }));

  // tout appel est compté, réussi ou non : c'est facturé dans les deux cas
  await enregistrer({ modele: response.model, usage: response.usage, quoi });

  if (response.stop_reason === 'refusal') throw new Error('refus du modèle');
  if (response.stop_reason === 'max_tokens') throw new Error('réponse tronquée');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`JSON hors schéma : ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' ; ')}`);
  return { dossier: parsed.data, usage: response.usage, model: response.model };
}
