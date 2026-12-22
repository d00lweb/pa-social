import { readFileSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fromRoot } from '../core/config.mjs';
import { frenchTypography } from './editorial.mjs';
import { resolvePlace, candidateZones, placeNames, geo, fold } from './geo.mjs';
import { checkDossier, checkCarrousel } from './guards.mjs';
import { CarrouselSchema } from './schema.mjs';
import { fallbackDossier, sansDate } from './fallback.mjs';
import { signalerIaIndisponible, iaRetablie, verifierBudget, COUPER_AU_PLAFOND } from './couts.mjs';
import { nextAngles, nextEmojiPositions } from './memory.mjs';
import { reparer } from './reparations.mjs';
import { lireArticle } from '../sources/article.mjs';
import { comptesProposes } from './comptes.mjs';

const ed = JSON.parse(readFileSync(fromRoot('config/editorial.json'), 'utf8'));
const system = readFileSync(fromRoot('prompts/editorial.md'), 'utf8');
const CACHE = fromRoot('.cache', 'dossiers');
const MAX_ATTEMPTS = 3;

const frDate = (ms) => new Date(ms).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const cleanCategories = (cats) => cats.filter((c) => !new RegExp(ed.internalCategoryPattern, 'i').test(c));

// Typographie française appliquée à tous les textes produits
function typeset(d) {
  const t = (s) => frenchTypography(String(s).replace(/'/g, '’'));
  return {
    ...d,
    rubrique: d.rubrique.trim().replace(/'/g, '’'),
    visuel: {
      titre: t(d.visuel.titre), surlignage: t(d.visuel.surlignage), description: t(d.visuel.description ?? ''), texte_alternatif: t(d.visuel.texte_alternatif),
      // carrousel à 3 slides (03/12/2026) ; absents d'un dossier plus ancien
      ...(Array.isArray(d.visuel.essentiel) ? { essentiel: d.visuel.essentiel.map((f) => ({ gros: t(f.gros), texte: t(f.texte) })) } : {}),
      ...(typeof d.visuel.sujet === 'string' ? { sujet: t(d.visuel.sujet) } : {}),
      ...(typeof d.visuel.accroche === 'string' ? { accroche: t(d.visuel.accroche) } : {}),
    },
    instagram: { ...d.instagram, texte: t(d.instagram.texte) },
    // Facebook : jamais de date dans le texte. Elle ouvre sur l'information la moins engageante,
    // et la carte d'aperçu comme l'article la donnent déjà. Retirée quelle que soit sa provenance.
    facebook: { ...d.facebook, texte: sansDate(t(d.facebook.texte)) },
    bluesky: { ...d.bluesky, texte: t(d.bluesky.texte) },
    threads: { texte: t(d.threads.texte), sujet: String(d.threads.sujet ?? '').trim().replace(/^#/, '') },
    x: { texte: t(d.x.texte) },
  };
}

// Sujet daté : la date n'est gardée que si elle est sûre. Mal formée, antérieure à la parution, à plus
// d'un an, ou posée sur un sujet durable : ignorée (le post suit alors la file ordinaire).
export function jourPerime(valeur, article, nature) {
  const j = String(valeur ?? '').trim();
  if (nature === 'evergreen' || !/^\d{4}-\d{2}-\d{2}$/.test(j)) return '';
  const t = Date.parse(`${j}T12:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== j) return '';
  const paru = new Date(article?.date ?? Date.now()).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
  return j < paru || t - (article?.date ?? Date.now()) > 366 * 24 * 3600e3 ? '' : j;
}

// Rubriques que les données d'un article autorisent : les thèmes, les zones d'identité que les
// données justifient, le département, la région, la commune détectée, les catégories du flux.
// La rubrique s'affiche en gros sur le visuel : ce qu'elle nomme doit exister dans l'article.
export function rubriquesPermises(article) {
  const place = resolvePlace(article);
  return [...ed.themes.map((t) => t.rubrique), ...candidateZones(article, place), ...geo.departments, geo.region, place?.name, ...cleanCategories(article.categories ?? [])].filter(Boolean);
}

// Une rubrique déjà écrite tient-elle encore ? Sert au contrôle d'un dossier repris dans la file,
// écrit avant que les règles ne se durcissent.
export function rubriqueJustifiee(article, rubrique) {
  const r = fold(rubrique);
  if (!r) return false;
  const source = fold([article.title, article.description, ...cleanCategories(article.categories ?? [])].join(' '));
  return rubriquesPermises(article).some((p) => fold(p) === r) || source.includes(r);
}

// Dossier du rédacteur écrit avant le carrousel à 3 slides (03/12/2026) : ni « L'essentiel » ni version.
// Depuis, chaque dossier porte sa version : un dossier gardé à 2 slides n'est plus confondu avec un ancien.
export function avantCarrousel3(dossier) {
  return dossier?.source === 'ia' && !dossier.promptVersion && !Array.isArray(dossier.visuel?.essentiel);
}

// Le carrousel est complet : « L'essentiel » et le sujet (l'accroche peut manquer : 2 slides)
export const carrouselComplet = (d) => Array.isArray(d?.visuel?.essentiel) && d.visuel.essentiel.length === 3 && Boolean(d.visuel.sujet?.trim());

// Ce que le rédacteur a lu de l'article : sert aussi au contrôle « rien d'inventé »
const sourceDe = (article, corps) => [article.title, article.description, cleanCategories(article.categories ?? []).join(', '), frDate(article.date), new Date(article.date).toISOString().slice(0, 10), corps].join('\n');

// Consigne courte du carrousel : ses règles sont reprises de la charte, jamais recopiées
export const REGLES_CARROUSEL = system.split('\n').filter((l) => /^- (\*\*Les slides 2 et 3|`sujet` \(|`essentiel` \(|`accroche` \()/.test(l)).join('\n');
const SYSTEM_CARROUSEL = `Tu es le rédacteur des réseaux sociaux de Passion Aquitaine. Les textes des réseaux sont déjà écrits ; il ne manque que les champs du carrousel Instagram (slides 2 et 3). Écris seulement \`sujet\`, \`essentiel\` et \`accroche\`, d'après l'article fourni.

${REGLES_CARROUSEL}

- N'invente rien : chaque chiffre et chaque nom propre viennent de l'article, écrits comme dans l'article.
- Les longueurs sont des maximums stricts, comptés en caractères, espaces compris, et tu as tendance à les dépasser : vise plus court, ${Math.round(ed.limits.sujetSlides * 0.85)} caractères pour \`sujet\`, ${Math.round(ed.limits.essentielTexte * 0.85)} pour chaque \`texte\` de \`essentiel\`, ${Math.round(ed.limits.accroche * 0.85)} pour \`accroche\`. Une ligne courte et claire vaut mieux qu'une ligne trop longue.
- \`premier_jet\`, s'il est fourni, a été refusé pour les raisons données dans \`corrections\` : garde ce qui était bon, raccourcis ou corrige le reste.
- Ne reprends pas la tournure des \`accroches_recentes\`.
- Si \`sensible\` est vrai, ou si \`ton\` vaut « drame » ou « penal » : ton sobre et factuel, aucune formule légère, aucun trait d'humour.`;

const typesetCarrousel = (c) => {
  const t = (s) => frenchTypography(String(s).replace(/'/g, '’'));
  return { sujet: t(c.sujet), essentiel: c.essentiel.map((f) => ({ gros: t(f.gros), texte: t(f.texte) })), accroche: t(c.accroche) };
};

// Les seuls champs du carrousel, redemandés au rédacteur (16/12/2026) : quand ses trois essais n'ont pas
// tenu les longueurs, l'article partait avec l'ancien carrousel (photo, puis aplat rouge). Rend les champs
// contrôlés, sans l'accroche si elle seule ne tient pas (2 slides), ou null.
export async function completerCarrousel(article, dossier, { memory = {}, log = console.log, depart = null, corrections = null, demander = null, lire = lireArticle, essais = 3 } = {}) {
  if (!demander && !process.env.ANTHROPIC_API_KEY) return null;
  const askEditor = demander ?? (await import('./ai.mjs')).askEditor;
  const { texte: corps = '' } = await lire(article.link).catch(() => ({ texte: '' }));
  const ctx = { source: sourceDe(article, corps), limits: ed.limits, knownNames: [...ed.knownNames, ...placeNames(), ...ed.themes.map((t) => t.rubrique)], rubrique: dossier.rubrique };
  const payload = {
    article: { titre: article.title, description: article.description, categories: cleanCategories(article.categories ?? []), date: frDate(article.date), texte: corps },
    rubrique: dossier.rubrique,
    sensible: Boolean(dossier.sensible),
    ton: dossier.tags?.ton ?? 'normal',
    titre_du_visuel: dossier.visuel?.titre ?? '',
    accroches_recentes: memory.angles3 ?? [],
    limites: { sujet: ed.limits.sujetSlides, essentiel_gros: ed.limits.essentielGros, essentiel_texte: ed.limits.essentielTexte, accroche: ed.limits.accroche },
    ...(depart ? { premier_jet: depart } : {}),
  };
  let corr = corrections;
  let deuxSlides = null;
  for (let essai = 1; essai <= essais; essai++) {
    let r;
    try {
      r = await askEditor({ system: SYSTEM_CARROUSEL, payload: corr ? { ...payload, corrections: corr } : payload, model: ed.model, effort: ed.effort, schema: CarrouselSchema, quoi: 'carrousel' });
    } catch (err) {
      log(`   Carrousel : rédacteur indisponible (${err.message})`);
      break;
    }
    if (r.essais > 1) log('   IA : sortie hors schéma, redemandée (carrousel)');
    const champs = typesetCarrousel(r.dossier);
    const problems = checkCarrousel(champs, ctx);
    if (!problems.length) {
      log(`   Carrousel écrit à part (essai ${essai})`);
      return champs;
    }
    const { accroche, ...sansAccroche } = champs;
    if (!deuxSlides && !checkCarrousel(sansAccroche, ctx).length) deuxSlides = sansAccroche;
    log(`   Carrousel, essai ${essai} refusé : ${problems.join(' | ')}`);
    corr = problems;
  }
  if (deuxSlides) log('   Carrousel écrit à part, sans 3ᵉ slide');
  return deuxSlides;
}

// Dossier de publication d'un article : IA contrôlée, sinon règles de secours
// `modele` et `effort` ne servent qu'aux essais comparatifs (scripts/essai-modele.mjs) : la
// production prend ceux de config/editorial.json, pour que l'essai passe par le même code qu'elle.
// `demander` et `lire` remplacent l'appel au rédacteur et la lecture de l'article dans les tests.
export async function buildDossier(article, { memory, useCache = false, log = console.log, modele = ed.model, effort = ed.effort, demander = null, lire = lireArticle } = {}) {
  const place = resolvePlace(article);
  const angles = nextAngles(memory, ed.angles, ed.networks);
  const emojiPlacement = nextEmojiPositions(memory, ed.emojiPositions, ed.networks);
  // Questions limitées (anti-appât) : angle « question », ou 1 article sur N pour Facebook et Threads
  const questions = Object.fromEntries(
    ed.networks.map((n) => [n, angles[n] === 'question intrigante' || (['facebook', 'threads'].includes(n) && memory.angleIndex % ed.questionEvery === 0)]),
  );
  const key = createHash('sha1').update(JSON.stringify([ed.promptVersion, article.guid, article.title, article.description])).digest('hex').slice(0, 16);
  const cacheFile = fromRoot('.cache', 'dossiers', `${key}.json`);

  if (useCache) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
      log(`   Dossier (cache ${cached.source}) : ${article.title}`);
      const ready = typeset(cached);
      ready.cached = true; // aucun appel IA facturé
      return ready;
    } catch {
      // pas en cache
    }
  }
  if (!demander && !process.env.ANTHROPIC_API_KEY) {
    log('   IA : pas de clé API, règles de secours');
    return fallbackDossier(article);
  }

  // Suivi de la dépense : un message Telegram au dépassement du plafond. Le rédacteur ne s'arrête
  // que si `couperAuPlafond` est activé — sinon on préfère quelques centimes de dépassement à une
  // publication dégradée. L'article serait alors reporté (6 h) avant de partir avec les règles.
  const budget = await verifierBudget({ now: Date.now() });
  if (budget.depasse && COUPER_AU_PLAFOND) {
    log(`   IA : budget du mois atteint (${budget.depense.toFixed(2)} $ sur ${budget.budget} $), règles de secours`);
    return { ...fallbackDossier(article), raison: 'budget-atteint' };
  }

  const askEditor = demander ?? (await import('./ai.mjs')).askEditor;
  // texte complet de l'article (03/12/2026) : les acteurs et les faits du corps, et les comptes Instagram
  // qu'il cite ; sans page lisible, le rédacteur travaille comme avant, sur le titre et la description
  const { texte: corps = '', instagram: instagramCites = [] } = await lire(article.link).catch(() => ({ texte: '', instagram: [] }));
  const source = sourceDe(article, corps);
  const payload = {
    article: { titre: article.title, description: article.description, categories: cleanCategories(article.categories), date: frDate(article.date), texte: corps },
    instagram_cites: instagramCites,
    // les derniers sur-titres de la 3ᵉ slide, à ne pas reprendre
    accroches_recentes: memory.angles3 ?? [],
    // comptes de référence des thèmes que l'article touche : le rédacteur garde ceux qui le concernent vraiment
    comptes_possibles: comptesProposes([article.title, article.description, cleanCategories(article.categories).join(' '), corps].join(' ')),
    lieu_detecte: place?.name ?? null,
    zones_possibles: candidateZones(article, place),
    angles,
    questions_autorisees: questions,
    emojis_recents: memory.emojis ?? {},
    emoji_placement: emojiPlacement,
    // Les accroches récentes ne servent qu'à éviter de se répéter : les 3 dernières, réduites à
    // leur ouverture, suffisent au rédacteur. La mémoire complète (10 par réseau) reste utilisée
    // localement par le contrôle de similarité, qui refuse un texte trop proche d'un ancien.
    // Envoyer les 50 textes entiers coûtait 3 055 jetons par appel, soit 1,5 centime.
    dernieres_accroches: Object.fromEntries(
      Object.entries(memory.recent ?? {}).map(([net, textes]) => [net, textes.slice(-3).map((t) => t.split('\n')[0].slice(0, 90))]),
    ),
  };

  let corrections = null;
  let reste = null;
  let deuxSlides = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let result;
    try {
      result = await askEditor({ system, payload: corrections ? { ...payload, corrections } : payload, model: modele, effort });
    } catch (err) {
      // un essai précédent a donné un dossier bon hors carrousel : on le garde, il est déjà payé
      if (reste) {
        log(`   IA indisponible à l'essai ${attempt} (${err.message}) : dossier de l'essai précédent gardé`);
        break;
      }
      log(`   IA indisponible (${err.message}) : règles de secours`);
      // prévenir une fois tant que ça dure : sans rédacteur, les cinq réseaux publient une copie dégradée
      await signalerIaIndisponible(err.message, { now: Date.now() }).catch(() => {});
      return { ...fallbackDossier(article), raison: 'ia-indisponible' };
    }
    // le rédacteur a répondu : une panne signalée plus tôt est réglée
    if (attempt === 1) await iaRetablie().catch(() => {});
    if (result.essais > 1) log('   IA : sortie hors schéma, redemandée');
    // Les rubriques permises sont plus étroites que les noms propres permis : une zone d'identité
    // n'est acceptable que si les données la justifient (voir candidateZones), sinon la rubrique
    // retombe sur la commune, le département ou un thème.
    const rubriquesAutorisees = rubriquesPermises(article);
    const controle = (d) => checkDossier(d, { ...ed, source, knownNames: [...ed.knownNames, ...placeNames(), ...ed.themes.map((t) => t.rubrique)], memory: memory.recent ?? {}, questions, recentEmojis: memory.emojis ?? {}, emojiPlacement, rubriquesAutorisees, sourceRubrique: [article.title, article.description, cleanCategories(article.categories).join(', ')].join('\n') });
    const finaliser = async (d, note) => {
      const final = {
        ...d,
        perime: jourPerime(d.perime, article, d.nature),
        source: 'ia',
        promptVersion: ed.promptVersion,
        model: result.model,
        usage: { input: result.usage.input_tokens, output: result.usage.output_tokens },
        angles,
      };
      await mkdir(CACHE, { recursive: true });
      await writeFile(cacheFile, JSON.stringify(final, null, 2));
      log(`   IA : dossier validé (essai ${attempt}${note}, ${result.usage.input_tokens} + ${result.usage.cache_read_input_tokens ?? 0} lus en cache + ${result.usage.output_tokens} tokens)`);
      return final;
    };

    const dossier = typeset(result.dossier);
    const problems = controle(dossier);
    if (!problems.length) return finaliser(dossier, '');

    // Réparation des défauts mécaniques avant de renoncer à un dossier par ailleurs correct
    const { repare, faits } = reparer(dossier, problems, { emojiPlacement, recentEmojis: memory.emojis ?? {}, sensitiveEmojis: ed.sensitiveEmojis, limits: ed.limits });
    if (faits.length && !controle(repare).length) return finaliser(repare, `, réparé : ${faits.join(', ')}`);

    // Seuls les champs du carrousel fautent : le reste du dossier est gardé si les essais suivants échouent,
    // et le carrousel est redemandé seul (16/12/2026). Jusque-là, l'article partait avec l'ancien carrousel.
    const corrige = faits.length ? repare : dossier;
    if (Array.isArray(corrige.visuel.essentiel)) {
      const { essentiel, sujet, accroche, ...visuelSeul } = corrige.visuel;
      const d2 = { ...corrige, visuel: visuelSeul };
      if (!reste && !controle(d2).length) reste = { d2, depart: { sujet, essentiel, accroche }, problemes: problems, finaliser };
      // l'accroche seule faute : 2 slides possibles, sans nouvel appel
      const sansAccroche = { ...corrige, visuel: { ...visuelSeul, sujet, essentiel } };
      if (!deuxSlides && !controle(sansAccroche).length) deuxSlides = { dossier: sansAccroche, finaliser };
    }

    log(`   IA essai ${attempt} refusé : ${problems.join(' | ')}`);
    corrections = problems;
  }
  if (reste) {
    const champs = await completerCarrousel(article, reste.d2, { memory, log, depart: reste.depart, corrections: reste.problemes, demander: askEditor, lire: async () => ({ texte: corps }) });
    if (champs) return reste.finaliser({ ...reste.d2, visuel: { ...reste.d2.visuel, ...champs } }, champs.accroche ? ', carrousel écrit à part' : ', carrousel écrit à part, 2 slides');
    if (deuxSlides) return deuxSlides.finaliser(deuxSlides.dossier, ', 2 slides');
    // Instagram le redemandera juste avant de publier (src/index.mjs)
    return reste.finaliser({ ...reste.d2, carrouselRedemande: 1 }, ', carrousel à redemander');
  }
  log('   IA : contrôles non satisfaits, règles de secours');
  return fallbackDossier(article);
}
