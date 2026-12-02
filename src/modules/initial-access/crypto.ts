import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { canonicalEmail, uuid } from '../auth/input.js';
import type { SealedInitialMail } from './ports.js';

/** Separate purpose/key namespace; never reuse recovery tokens or invitation tables. */
export class InitialAccessCrypto {
  constructor(private readonly encryptionKey: Buffer) {
    if (encryptionKey.length !== 32) throw new Error('Configuración de acceso inicial inválida');
  }
  password(): string { return `A!${randomBytes(32).toString('base64url')}`; }
  changeToken(): string { return randomBytes(32).toString('base64url'); }
  changeHash(token: string): string {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Autorización inicial inválida');
    return createHash('sha256').update('initial-access-change\0').update(token).digest('hex');
  }
  seal(accessId: string, email: string, temporaryPassword: string): SealedInitialMail {
    if (!uuid.test(accessId) || canonicalEmail(email) !== email || !/^A![A-Za-z0-9_-]{43}$/.test(temporaryPassword)) throw new Error('Entrada de acceso inicial inválida');
    const nonce = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, nonce);
    cipher.setAAD(Buffer.from(`initial-access-mail\0${accessId}`));
    const payload = Buffer.concat([cipher.update(JSON.stringify({ email, temporaryPassword }), 'utf8'), cipher.final()]);
    return { payload: payload.toString('hex'), nonce: nonce.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
  }
  open(accessId: string, sealed: SealedInitialMail): { email: string; temporaryPassword: string } {
    if (!uuid.test(accessId) || !/^[a-f0-9]{24}$/.test(sealed.nonce) || !/^[a-f0-9]{32}$/.test(sealed.tag)
      || !/^(?:[a-f0-9]{2}){1,4096}$/.test(sealed.payload)) throw new Error('Payload de acceso inicial inválido');
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(sealed.nonce, 'hex'));
    decipher.setAAD(Buffer.from(`initial-access-mail\0${accessId}`)); decipher.setAuthTag(Buffer.from(sealed.tag, 'hex'));
    const raw: unknown = JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.payload, 'hex')), decipher.final()]).toString('utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Payload de acceso inicial inválido');
    const result = raw as Record<string, unknown>;
    if (Object.keys(result).sort().join() !== 'email,temporaryPassword' || typeof result.email !== 'string'
      || canonicalEmail(result.email) !== result.email || typeof result.temporaryPassword !== 'string'
      || !/^A![A-Za-z0-9_-]{43}$/.test(result.temporaryPassword)) throw new Error('Payload de acceso inicial inválido');
    return { email: result.email, temporaryPassword: result.temporaryPassword };
  }
}
