import { z } from 'zod';

// Dossier de publication produit par l'IA pour un article (les limites sont contrôlées par guards.mjs)
export const DossierSchema = z.object({
  nature: z.enum(['actu_chaude', 'actu', 'evergreen']),
  sensible: z.boolean(),
  // sujet daté (14/12/2026) : dernier jour où publier a encore un intérêt, « AAAA-MM-JJ » ; chaîne vide sinon
  perime: z.string(),
  rubrique: z.string(),
  visuel: z.object({
    titre: z.string(),
    surlignage: z.string(),
    description: z.string(),
    texte_alternatif: z.string(),
    // carrousel (maquettes v3, 03/12/2026) : le sujet en gros sur les slides 2 et 3, « L'essentiel » en
    // 3 faits, l'accroche de la 3ᵉ slide (2ᵉ photo de l'article)
    sujet: z.string(),
    essentiel: z.array(z.object({ gros: z.string(), texte: z.string() })),
    accroche: z.string(),
  }),
  // entités réellement citées ou impliquées, par ordre de pertinence ; liste vide si aucune. Le type
  // dit comment chercher leur compte : un festival s'abrège en « fest », un artiste ajoute
  // « official » ou « band », un lieu porte souvent sa ville dans son pseudo.
  entites: z.array(z.object({
    nom: z.string(),
    role: z.enum(['sujet', 'acteur', 'cible', 'source', 'tutelle', 'theme']),
    type: z.enum(['evenement', 'artiste', 'personne', 'elu', 'lieu', 'organisation']),
  })),
  // domaines dont relève l'article, en un mot chacun : ils servent à chercher les organisations
  // françaises de référence du sujet, jamais à écrire les textes. « matrimoine » relève du
  // féminisme et du patrimoine ; un frelon qui attaque des ruches relève de l'apiculture.
  domaines: z.array(z.string()),
  // tags Instagram (03/12/2026) : ton (drame humain ou affaire pénale : pas de tag de personne), la commune
  // concernée (vie de ses habitants, mise en valeur) et un sujet de sortie ou de découverte (office de tourisme)
  tags: z.object({ ton: z.enum(['normal', 'drame', 'penal']), commune: z.boolean(), tourisme: z.boolean() }),
  // comptes de référence choisis parmi `comptes_possibles` (config/themes.json) : 0 à 4, ceux qui concernent vraiment l'article
  comptes_theme: z.array(z.string()),
  // localisation du sujet : du plus précis au plus large, chaîne vide si inconnu
  lieu: z.object({ precis: z.string(), ville: z.string(), departement: z.string() }),
  instagram: z.object({ texte: z.string(), hashtags: z.array(z.string()) }),
  // potentiel Instagram (20/12/2026) : note de 1 à 5 et sa raison ; sous le seuil, le sujet attend en réserve
  instagram_potentiel: z.object({ note: z.number().int(), raison: z.string() }),
  facebook: z.object({ texte: z.string() }),
  bluesky: z.object({ texte: z.string(), hashtag: z.string() }),
  threads: z.object({ texte: z.string(), sujet: z.string() }),
  x: z.object({ texte: z.string() }),
});

// Les seuls champs du carrousel, redemandés quand le dossier n'a pas pu les tenir (16/12/2026)
export const CarrouselSchema = z.object({
  sujet: z.string(),
  essentiel: z.array(z.object({ gros: z.string(), texte: z.string() })),
  accroche: z.string(),
});
