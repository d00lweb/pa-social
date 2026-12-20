// Contrôle strict d'un fichier de recherche des comptes, avant son envoi : le robot le lira-t-il en entier,
// et ne contient-il que les champs permis ? Aucun réseau, aucun état écrit.
//   node scripts/tags-valider.mjs tags/recherches/<id>.json
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { validerRecherche, idRecherche } from '../src/brain/recherche-tags.mjs';

const CHAMPS = ['v', 'guid', 'lien', 'faitLe', 'origine', 'comptes'];
const CHAMPS_COMPTE = ['pseudo', 'nom', 'role', 'type', 'page', 'raison', 'critique'];

export function controler(contenu, nomFichier) {
  let j;
  try {
    j = JSON.parse(String(contenu));
  } catch {
    return { ok: false, raison: 'JSON illisible' };
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, raison: 'pas un objet' };
  const enTrop = Object.keys(j).filter((k) => !CHAMPS.includes(k));
  if (enTrop.length) return { ok: false, raison: `champs non permis : ${enTrop.join(', ')}` };
  if (typeof j.lien !== 'string' || !/^https:\/\/[^\s"<>]+$/.test(j.lien) || j.lien.length > 500) return { ok: false, raison: 'lien de l’article invalide' };
  if (nomFichier !== `${idRecherche(j.guid)}.json`) return { ok: false, raison: 'nom de fichier sans rapport avec le guid' };
  const comptesEnTrop = (Array.isArray(j.comptes) ? j.comptes : []).flatMap((c) => Object.keys(c ?? {}).filter((k) => !CHAMPS_COMPTE.includes(k)));
  if (comptesEnTrop.length) return { ok: false, raison: `champs de compte non permis : ${[...new Set(comptesEnTrop)].join(', ')}` };
  const lu = validerRecherche(j, j.guid);
  if (!lu) return { ok: false, raison: 'fichier que le robot ignorerait (version, guid, date, origine)' };
  if (lu.comptes.length !== j.comptes.length) return { ok: false, raison: `${j.comptes.length - lu.comptes.length} compte(s) que le robot écarterait` };
  return { ok: true, comptes: lu.comptes.length };
}

if (process.argv[1] && basename(process.argv[1]) === 'tags-valider.mjs') {
  const f = process.argv[2] ?? '';
  let r;
  try {
    r = controler(readFileSync(f, 'utf8'), basename(f));
  } catch {
    r = { ok: false, raison: 'fichier introuvable' };
  }
  console.log(JSON.stringify(r));
  process.exitCode = r.ok ? 0 : 1;
}
