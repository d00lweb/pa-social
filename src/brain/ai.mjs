import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { DossierSchema } from './schema.mjs';
import { enregistrer } from './couts.mjs';

let client;

// Un appel Claude : sortie JSON contrainte par le schéma (dossier, ou seuls champs du carrousel), repli serveur automatique en cas de refus
export async function askEditor({ system, payload, model, effort, quoi = 'dossier', schema = DossierSchema }) {
  client ??= new Anthropic();
  const response = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    output_config: { effort, format: zodOutputFormat(schema) },
    messages: [{ role: 'user', content: JSON.stringify(payload, null, 1) }],
  });

  // tout appel est compté, réussi ou non : c'est facturé dans les deux cas
  await enregistrer({ modele: response.model, usage: response.usage, quoi });

  if (response.stop_reason === 'refusal') throw new Error('refus du modèle');
  if (response.stop_reason === 'max_tokens') throw new Error('réponse tronquée');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`JSON hors schéma : ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' ; ')}`);
  return { dossier: parsed.data, usage: response.usage, model: response.model };
}
