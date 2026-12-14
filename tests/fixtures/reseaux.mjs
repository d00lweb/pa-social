import { readFileSync } from 'node:fs';

// Réglages des réseaux figés pour les tests du moteur (créneaux du 14/12/2026). Les créneaux se règlent
// depuis le dashboard, qui rejoue tous les tests avant d'enregistrer : un test qui recopierait les
// horaires de config/channels.json ferait refuser tout changement. Les tests du moteur lisent donc ces
// réglages-ci ; seuls les garde-fous généraux (hors nuit, écart, plafond) lisent le vrai fichier.
export const RESEAUX = JSON.parse(readFileSync(new URL('./reseaux.json', import.meta.url), 'utf8'));
