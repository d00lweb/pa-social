// Mise en lignes de l'accroche d'une miniature, sans navigateur (14/12/2026). Mêmes règles que le montage
// (`composer`, src/media/miniature.mjs), avec les largeurs mesurées de la police (montserrat-900.json).
// Sert au contrôle des textes : une accroche n'est acceptée que si elle tient en une ou deux lignes pleines.
import { readFileSync } from 'node:fs';

const T = JSON.parse(readFileSync(new URL('./montserrat-900.json', import.meta.url), 'utf8'));

// Les règles de la miniature, communes au montage et au contrôle (px, pour un corps de 100)
export const REGLES = {
  LARG: 936, // largeur du bloc de texte
  SMAX: 210, // corps le plus grand
  SMIN: 78, // en dessous, la ligne n'est plus acceptée
  LISIBLE: 88, // corps visé pour la plus petite ligne
  HMAX: 450, // hauteur du bloc
  ECART: 1.4, // aucune ligne plus de 1,4 fois la plus petite (un mot seul reste dosé)
  MARQUE: 26, // marges du surlignage
  FAIBLES: ['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'à', 'au', 'aux', 'en', 'et', 'ou', 'vos', 'nos', 'ses', 'son', 'sa', 'mon', 'ma', 'ce', 'cet', 'cette', 'qui', 'que', 'sur', 'par', 'pour', 'dans', 'avec', 'sans', 'chez', ':'],
};

// L'accroche en jetons : un mot chacun, la partie surlignée d'un seul bloc, ponctuation double collée à son mot
export function jetons(texte, mot) {
  const simple = (x) => x.replace(/\s+([:;!?»])/g, '\u00a0$1').replace(/(«)\s+/g, '$1\u00a0').split(/[ \t\n]+/).filter(Boolean).map((t) => ({ t }));
  const t = String(texte ?? '');
  if (!mot || !t.includes(mot)) return simple(t);
  return [...simple(t.slice(0, t.indexOf(mot))), { t: mot, mark: true }, ...simple(t.slice(t.indexOf(mot) + mot.length))];
}

// Largeur d'un texte au corps 100 (px), interlettrage compris
export const largeur = (texte) => [...String(texte ?? '')].reduce((s, c) => s + (c === ' ' ? T.espace : c === '\u00a0' ? T.insecable : c === '\u202f' ? T.fine : T.c[c] ?? T.defaut), 0);
const largeurLigne = (l) => l.reduce((s, j, i) => s + largeur(j.t) + (j.mark ? REGLES.MARQUE : 0) + (i ? T.espace : 0), 0);

// La mise en une ou deux lignes que le montage retiendra : { lignes, tailles }, ou null s'il lui faudrait trois
// lignes ou un corps trop petit. `marge` : prudence sur la mesure (pas de crénage dans la table).
export function deuxLignes(accroche, surlignage = '', { marge = 2, ecart = REGLES.ECART - 0.04 } = {}) {
  const { LARG, SMAX, LISIBLE, HMAX } = REGLES;
  const faibles = new Set(REGLES.FAIBLES);
  const js = jetons(accroche, surlignage);
  const n = js.length;
  if (!n) return null;
  let mieux = null;
  for (const c of [[], ...Array.from({ length: n - 1 }, (_, a) => [a + 1])]) {
    const bornes = [0, ...c, n];
    const lignes = bornes.slice(0, -1).map((b, i) => js.slice(b, bornes[i + 1]));
    const nat = lignes.map((l) => 100 * LARG / largeurLigne(l));
    const min = Math.min(...nat);
    const tailles = nat.map((t) => Math.min(t, SMAX, ecart * min));
    // une ligne retenue (elle ne remplit pas la largeur) n'est admise que faite d'un seul bloc
    const pleine = tailles.every((t, i) => !(t < nat[i] - 0.5) || lignes[i].length === 1);
    const haut = tailles.reduce((x, t) => x + t * 1.04, 0) + 12 * (lignes.length - 1);
    const faible = lignes.slice(0, -1).some((l) => faibles.has(l.at(-1).t.toLowerCase().replace(/[’']$/, '')));
    if (!pleine || faible || min < LISIBLE + marge || haut > HMAX) continue;
    const note = Math.min(min, SMAX) - 15 * (Math.max(...tailles) / min - 1) - (lignes.length - 1);
    if (!mieux || note > mieux.note) mieux = { note, lignes: lignes.map((l) => l.map((j) => j.t).join(' ')), tailles: tailles.map(Math.round) };
  }
  return mieux && { lignes: mieux.lignes, tailles: mieux.tailles };
}
