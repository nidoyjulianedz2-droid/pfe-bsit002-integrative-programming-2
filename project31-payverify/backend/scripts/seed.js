// Seeds FICTIONAL demo accounts. No real names or personal records.
// student3 deliberately has no notification channel: it is the controlled permanent-failure case.
import crypto from 'node:crypto';
import { openDb } from '../src/db.js';
import { hashPassword } from '../src/security/passwords.js';

export const DEMO_USERS = [
  { username: 'student1', display: 'Student One (fictional)', role: 'STUDENT', channel: 'EMAIL_SIM' },
  { username: 'student2', display: 'Student Two (fictional)', role: 'STUDENT', channel: 'EMAIL_SIM' },
  { username: 'student3', display: 'Student Three (fictional, no contact on file)', role: 'STUDENT', channel: null },
  { username: 'verifier1', display: 'Cashier Verifier One', role: 'VERIFIER', channel: null },
  { username: 'verifier2', display: 'Cashier Verifier Two', role: 'VERIFIER', channel: null },
  { username: 'staff1', display: 'Service Staff One', role: 'STAFF', channel: null },
];

export function seed(db, password, users = DEMO_USERS) {
  const ins = db.prepare(`INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, active, notify_channel, created_at)
                          VALUES (?,?,?,?,?,1,?,?)`);
  let created = 0;
  for (const u of users) {
    created += ins.run(crypto.randomUUID(), u.username, u.display, u.role, hashPassword(password), u.channel, new Date().toISOString()).changes;
  }
  return created;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pw = process.env.SEED_DEMO_PASSWORD;
  if (!pw || pw === 'CHANGE_ME' || pw.length < 10) {
    console.error('Set SEED_DEMO_PASSWORD (at least 10 characters) in .env.local first.');
    process.exit(1);
  }
  const db = openDb(process.env.DB_FILE || './data/payverify.db');
  console.log(`Seeded ${seed(db, pw)} fictional demo users.`);
  db.close();
}
