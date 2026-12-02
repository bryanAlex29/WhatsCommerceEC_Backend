import { randomUUID } from 'node:crypto';
import { uuid } from '../auth/input.js';
import type { InitialAccessCrypto } from './crypto.js';
import type { InitialAccessDeliveryPort } from './ports.js';

export interface InitialAccessMailer { send(email: string, temporaryPassword: string): Promise<boolean> }
/** At-least-once transport, never an exactly-once SMTP claim. Obsolete passwords are unusable. */
export async function deliverInitialAccess(id: string, port: InitialAccessDeliveryPort, crypto: InitialAccessCrypto, mailer: InitialAccessMailer): Promise<void> {
  if (!uuid.test(id)) throw new Error('INITIAL_REFERENCE_INVALID');
  const lease = randomUUID(); const sealed = await port.claim(id, lease);
  if (!sealed) return;
  let accepted = false;
  try {
    const value = crypto.open(id, sealed);
    accepted = await mailer.send(value.email, value.temporaryPassword) === true;
  } catch { /* Never forward SMTP/HTTP, secrets or decrypted payloads. */ }
  await port.finish(id, lease, accepted);
}
