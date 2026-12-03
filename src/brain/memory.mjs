import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fromRoot } from '../core/config.mjs';

const DEFAULT_DIR = fromRoot('state');

// { angleIndex, recent: { réseau: [débuts des dernières accroches] } }
export async function loadMemory(dir = DEFAULT_DIR) {
  try {
    return JSON.parse(await readFile(join(dir, 'memory.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { angleIndex: 0, recent: {} };
    throw e;
  }
}

export async function saveMemory(memory, dir = DEFAULT_DIR) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'memory.json'), `${JSON.stringify(memory, null, 2)}\n`);
}

// Un angle différent par réseau, décalé d'un cran à chaque article
export function nextAngles(memory, angles, networks) {
  const start = (memory.angleIndex ?? 0) % angles.length;
  memory.angleIndex = start + 1;
  return Object.fromEntries(networks.map((net, i) => [net, angles[(start + i) % angles.length]]));
}

// Placement de l'emoji : différent d'un réseau à l'autre, décalé à chaque article (après nextAngles).
// Facebook est tenu à l'écart de la position « en tête » : sur ce réseau, le texte est coupé vers
// 125 caractères et les premiers mots doivent porter le fait, pas un pictogramme.
// Facebook ne tient qu'en une phrase, posée au-dessus de la carte d'aperçu : l'emoji la referme,
// toujours. Placé en tête il mange les premiers mots, placé au milieu il coupe la lecture
// (« Ils seront plus de 💃 200 danseurs… »).
const PLACEMENT_IMPOSE = { facebook: 'en fin de texte' };
export function nextEmojiPositions(memory, positions, networks) {
  const start = ((memory.angleIndex ?? 1) * 3) % positions.length;
  return Object.fromEntries(networks.map((net, i) => [net, PLACEMENT_IMPOSE[net] ?? positions[(start + i) % positions.length]]));
}

// Mentions passées, réseau par réseau, de la plus ancienne à la plus récente, et celles du dernier
// article. La première fait tourner les comptes non directement concernés (le moins récemment
// mentionné d'abord) ; la seconde empêche qu'un même compte revienne deux articles de suite.
// `plan` : { réseau: [comptes] }, tel que rendu par resoudreComptes.
export function retenirMentions(memory, plan = {}, taille = 150) {
  memory.mentionsParReseau ??= {};
  memory.dernieresMentions ??= {};
  for (const [reseau, comptes] of Object.entries(plan ?? {})) {
    const handles = (comptes ?? []).map((c) => c.handle).filter(Boolean);
    memory.dernieresMentions[reseau] = handles;
    if (handles.length) memory.mentionsParReseau[reseau] = [...(memory.mentionsParReseau[reseau] ?? []), ...handles].slice(-taille);
  }
  return memory;
}

export function remember(memory, dossier, networks, size) {
  memory.recent ??= {};
  memory.emojis ??= {};
  for (const net of networks) {
    const text = dossier[net]?.texte;
    if (!text) continue;
    memory.recent[net] = [...(memory.recent[net] ?? []), text.slice(0, 160)].slice(-size);
    const emojis = (text.match(/\p{Extended_Pictographic}/gu) ?? []);
    memory.emojis[net] = [...(memory.emojis[net] ?? []), emojis].slice(-2);
  }
  // accroches de la 3ᵉ slide : jamais la même tournure deux fois de suite (03/12/2026)
  const accroche = dossier.visuel?.accroche?.trim();
  if (accroche) memory.angles3 = [...(memory.angles3 ?? []), accroche.slice(0, 80)].slice(-4);
}
