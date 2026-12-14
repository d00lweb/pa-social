import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fiche, autrePays } from '../src/sources/wikidata.mjs';

// Le 12/12/2026, un carrousel a tagué @minvws, le ministère néerlandais de la Santé, et @mase_it, un
// ministère italien : leurs fiches Wikidata portent le même nom français que les nôtres, et des comptes.

const pays = (...ids) => ({ P17: ids.map((id) => ({ mainsnak: { datavalue: { value: { id } } } })) });
const origine = (id) => ({ P495: [{ mainsnak: { datavalue: { value: { id } } } }] });
const chaine = (prop, valeur) => ({ [prop]: [{ mainsnak: { datavalue: { value: valeur } } }] });

test('autre pays : un pays renseigné, sans la France', () => {
  assert.equal(autrePays(pays('Q55')), true, 'Pays-Bas');
  assert.equal(autrePays(pays('Q142')), false, 'France');
  assert.equal(autrePays(pays('Q70972', 'Q142')), false, 'royaume de France puis France');
  assert.equal(autrePays(origine('Q408')), true, 'œuvre australienne');
  assert.equal(autrePays({ ...origine('Q142'), ...pays('Q30') }), false, 'la France est citée');
  assert.equal(autrePays({}), false, 'pas de pays sur la fiche (une personne, une marque) : rien à dire');
  assert.equal(autrePays(undefined), false);
});

test('une fiche homonyme d’un autre pays n’est gardée que si l’article en parle', async () => {
  const fiches = {
    Q1: { label: 'ministère de la Santé', description: 'ministère néerlandais', claims: { ...pays('Q55'), ...chaine('P2003', 'minvws') } },
    Q2: { label: 'ministère de la Santé', description: 'ministère français chargé de la santé publique', claims: pays('Q142') },
    Q3: { label: 'Sagrada Família', description: 'basilique de Barcelone, en Espagne', claims: { ...pays('Q29'), ...chaine('P2003', 'sagradafamilia') } },
    Q5: { label: 'King Kong', description: 'comédie musicale australienne', claims: { ...origine('Q408'), ...chaine('P856', 'https://www.kingkongliveonstage.com') } },
    Q4: { label: 'Institut du sommeil', description: 'centre de recherche de Montréal', claims: { ...pays('Q16'), ...chaine('P2003', 'institutsommeil') } },
  };
  const avant = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const cherche = u.searchParams.get('search')?.toLowerCase();
    const id = u.searchParams.get('ids');
    const corps = u.searchParams.get('action') === 'wbsearchentities'
      ? { search: Object.entries(fiches).filter(([, f]) => f.label.toLowerCase() === cherche).map(([k, f]) => ({ id: k, label: f.label, description: f.description })) }
      : { entities: { [id]: { claims: fiches[id].claims } } };
    return { ok: true, json: async () => corps };
  };
  try {
    const sante = await fiche('ministère de la Santé', 'Le ministère de la Santé lance une campagne de vaccination en Gironde et dans les Landes.');
    assert.equal(sante?.id, 'Q2', 'la fiche française, même sans compte');
    assert.equal(sante?.insta, null);
    // la seule fiche est étrangère et l'article n'en dit rien : aucune fiche plutôt qu'un compte d'ailleurs
    assert.equal(await fiche('Institut du sommeil', 'À Bordeaux, l’Institut du sommeil ouvre une consultation pour les adolescents.'), null);
    // l'agence d'architecture King Kong n'est pas la comédie musicale
    assert.equal(await fiche('King Kong', 'À Bordeaux, l’ancienne halle Soferti devient un hôtel dessiné par l’agence King Kong pour le groupe Cardinal.'), null);
    // l'article parle bien de l'étranger : la fiche reste
    const basilique = await fiche('Sagrada Família', 'Près de 1000 logements menacés pour finir la Sagrada Família : à Barcelone, les riverains résistent.');
    assert.equal(basilique?.insta, 'sagradafamilia');
    // sans contexte, rien ne permet de juger : comme avant
    assert.equal((await fiche('Institut du sommeil'))?.insta, 'institutsommeil');
  } finally {
    globalThis.fetch = avant;
  }
});
