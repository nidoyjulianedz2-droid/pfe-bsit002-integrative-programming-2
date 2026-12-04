// Generates backend/.env.local with fresh random development secrets.
// .env.local is git-ignored. Never commit it, paste it into chat, or put it in screenshots.
import crypto from 'node:crypto';
import fs from 'node:fs';

const target = new URL('../.env.local', import.meta.url);
if (fs.existsSync(target) && !process.argv.includes('--force')) {
  console.error('.env.local already exists. Use --force to overwrite.');
  process.exit(1);
}
const example = fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64');
const demoPassword = crypto.randomBytes(9).toString('base64url');
const out = example
  .replace('TOKEN_SIGNING_KEY=CHANGE_ME', `TOKEN_SIGNING_KEY=${rnd()}`)
  .replace('REF_ENCRYPTION_KEYS=k1:CHANGE_ME', `REF_ENCRYPTION_KEYS=k1:${rnd()}`)
  .replace('REF_FINGERPRINT_KEY=CHANGE_ME', `REF_FINGERPRINT_KEY=${rnd()}`)
  .replace('NOTIFY_SIGNING_KEY=CHANGE_ME', `NOTIFY_SIGNING_KEY=${rnd()}`)
  .replace('SEED_DEMO_PASSWORD=CHANGE_ME', `SEED_DEMO_PASSWORD=${demoPassword}`);
fs.writeFileSync(target, out, { mode: 0o600 });
console.log('Wrote backend/.env.local with new random development secrets (file mode 600).');
console.log('The demo account password is the SEED_DEMO_PASSWORD value inside that file.');
