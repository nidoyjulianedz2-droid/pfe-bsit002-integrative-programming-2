// Entry point: run the simulated notification service on its own (npm run notify-sim).
import { startReceiver } from './receiver.js';
import { createLogger } from '../logger.js';

const raw = process.env.NOTIFY_SIGNING_KEY;
if (!raw || raw.includes('CHANGE_ME')) {
  console.error('NOTIFY_SIGNING_KEY is required');
  process.exit(1);
}
const log = createLogger({ service: 'notify-sim', level: process.env.LOG_LEVEL || 'info' });
const port = Number(process.env.NOTIFY_SIM_PORT || 4100);
startReceiver({ signingKey: Buffer.from(raw, 'base64'), log, port }).then(({ port: p }) => log.info('notify_sim.listening', { port: p }));
