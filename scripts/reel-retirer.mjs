// Retire du site la vidéo, la miniature et la fiche d'un Reel annulé par la rédaction.
//   node --env-file=.env scripts/reel-retirer.mjs <racine>      ex. : 20261213-73378ec4 (ou essai-20261210-5c6cb2d8)
// À faire après avoir ajouté l'article à « ecartes » dans config/reels.json : sinon la vidéo serait refabriquée.
import { supprimerFichiers } from '../src/storage/ftp.mjs';
import { fichiersReel } from '../src/channels/reels.mjs';

const base = String(process.argv[2] ?? '');
if (!/^(essai-)?\d{8}-[0-9a-f]{8}$/.test(base)) {
  console.error('Racine attendue : AAAAMMJJ-xxxxxxxx (celle des visuels de l\'article), avec ou sans « essai- » devant.');
  process.exit(1);
}
const ftp = { host: process.env.SFTP_HOST, user: process.env.SFTP_USER, pass: process.env.SFTP_PASS, dir: process.env.SFTP_DIR };
if (!ftp.host) { console.error('Accès au site absent (.env).'); process.exit(1); }
const retires = await supprimerFichiers(ftp, Object.values(fichiersReel(base)));
console.log(retires.length ? `Retiré du site : ${retires.join(', ')}` : 'Rien à retirer : ces fichiers ne sont pas sur le site.');
