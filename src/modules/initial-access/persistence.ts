import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Principal } from '../auth/crypto.js';
import { AuthError, unavailable } from '../auth/errors.js';
import { canonicalEmail, uuid } from '../auth/input.js';
import { RateLimitError } from '../auth/rate-limit.js';
import { ScopedPersistence } from '../auth/persistence/adapters.js';
import type { AccessReceipt, InitialAccessPort, PreparedAccess, TemporaryCredential, InitialAccessDeliveryPort, SealedInitialMail } from './ports.js';

type Json = Record<string, unknown>;
function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  return value as Json;
}
function envelope(rows: unknown): Json {
  if (!Array.isArray(rows) || rows.length !== 1) return unavailable();
  const value = object(object(rows[0]).result);
  if (typeof value.code !== 'string') return unavailable();
  return value;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) return unavailable();
  return value;
}
function ok(result: Json): unknown {
  if (result.code !== 'OK') return unavailable();
  return result.value;
}
class PlatformInitialAccess extends ScopedPersistence {
  constructor(client: PrismaClient) { super(client, 'wc_platform'); }
  recipient(principal: Principal, companyId: string): Promise<string> {
    return this.transaction('initial_recipient',principal,companyId,async tx => {
      const result = envelope(await tx.$queryRaw`SELECT app_api.initial_recipient(${principal.userId}::uuid,${principal.sessionId}::uuid,${companyId}::uuid) AS result`);
      if (result.code !== 'OK') {
        const status = ({ UNAUTHENTICATED:401,SESSION_REVOKED:401,SESSION_EXPIRED:401,FORBIDDEN:403,RESOURCE_NOT_FOUND:404 } as Record<string,number>)[String(result.code)];
        if (!status) return unavailable();
        throw new AuthError(status,String(result.code),'No se pudo consultar el acceso inicial.');
      }
      if (typeof result.value !== 'string' || canonicalEmail(result.value) !== result.value) return unavailable();
      return result.value;
    });
  }
  prepare(principal: Principal, companyId: string, input: PreparedAccess, resend: boolean): Promise<AccessReceipt> {
    return this.transaction('initial_prepare', principal, companyId, async tx => {
      const mail = input.sealedMail;
      const result = envelope(await tx.$queryRaw`SELECT app_api.initial_prepare(${principal.userId}::uuid,${principal.sessionId}::uuid,
        ${companyId}::uuid,${input.accessId}::uuid,${input.email}::text,${input.passwordHash}::text,
        ${mail.payload}::text,${mail.nonce}::text,${mail.tag}::text,${resend}::boolean) AS result`);
      if (result.code === 'RATE_LIMITED') {
        if (typeof result.retryAfter !== 'number' || !Number.isSafeInteger(result.retryAfter) || result.retryAfter < 1) return unavailable();
        throw new RateLimitError(result.retryAfter);
      }
      const statuses: Record<string, number> = { UNAUTHENTICATED: 401, SESSION_EXPIRED: 401, SESSION_REVOKED: 401,
        FORBIDDEN: 403, RESOURCE_NOT_FOUND: 404, INITIAL_COMPANY_STATE: 409, INITIAL_ACCESS_EXISTS: 409, ACCESS_EMAIL_ALREADY_USED: 409 };
      if (result.code !== 'OK') {
        const status = statuses[String(result.code)];
        if (!status) return unavailable();
        throw new AuthError(status, String(result.code), 'No se pudo preparar el acceso inicial.');
      }
      const value = object(result.value);
      if (typeof value.accessId !== 'string' || !uuid.test(value.accessId) || value.accessId !== input.accessId) return unavailable();
      return { accessId: value.accessId, expiresAt: date(value.expiresAt) };
    });
  }
}
class IdentityInitialAccess extends ScopedPersistence {
  constructor(client: PrismaClient) { super(client, 'wc_identity'); }
  credential(email: string): Promise<TemporaryCredential | null> {
    return this.transaction('initial_credential', undefined, undefined, async tx => {
      const value = ok(envelope(await tx.$queryRaw`SELECT app_api.initial_credential(${email}::text) AS result`));
      if (value === null) return null;
      const row = object(value);
      if (typeof row.accessId !== 'string' || !uuid.test(row.accessId) || typeof row.passwordHash !== 'string'
        || !row.passwordHash.startsWith('$argon2id$v=19$')) return unavailable();
      return { accessId: row.accessId, passwordHash: row.passwordHash };
    });
  }
  consume(email: string, expected: TemporaryCredential, changeHash: string): Promise<{ expiresAt: string } | null> {
    return this.transaction('initial_consume', undefined, undefined, async tx => {
      const result = envelope(await tx.$queryRaw`SELECT app_api.initial_consume(${email}::text,${expected.accessId}::uuid,
        ${expected.passwordHash}::text,${changeHash}::text) AS result`);
      if (result.code === 'INVALID_INITIAL_ACCESS') return null;
      return { expiresAt: date(object(ok(result)).expiresAt) };
    });
  }
  complete(email: string, changeHash: string, passwordHash: string): Promise<boolean> {
    return this.transaction('initial_complete', undefined, undefined, async tx => {
      const result = envelope(await tx.$queryRaw`SELECT app_api.initial_complete(${email}::text,${changeHash}::text,${passwordHash}::text) AS result`);
      if (result.code === 'INVALID_INITIAL_ACCESS') return false;
      ok(result); return true;
    });
  }
}
/** Explicit separate runtime clients: platform cannot read credential hashes, identity cannot prepare access. */
export class PrismaInitialAccessPort implements InitialAccessPort {
  private readonly platform: PlatformInitialAccess;
  private readonly identity: IdentityInitialAccess;
  constructor(platformClient: PrismaClient, identityClient: PrismaClient) {
    this.platform = new PlatformInitialAccess(platformClient); this.identity = new IdentityInitialAccess(identityClient);
  }
  recipient(principal: Principal, companyId: string): Promise<string> { return this.platform.recipient(principal,companyId); }
  prepare(principal: Principal, companyId: string, input: PreparedAccess, resend: boolean): Promise<AccessReceipt> {
    return this.platform.prepare(principal, companyId, input, resend);
  }
  credential(email: string): Promise<TemporaryCredential | null> { return this.identity.credential(email); }
  consume(email: string, expected: TemporaryCredential, changeHash: string): Promise<{ expiresAt: string } | null> {
    return this.identity.consume(email, expected, changeHash);
  }
  complete(email: string, changeHash: string, passwordHash: string): Promise<boolean> { return this.identity.complete(email, changeHash, passwordHash); }
}
export class PrismaInitialAccessDeliveryPort extends ScopedPersistence implements InitialAccessDeliveryPort {
  constructor(client: PrismaClient) { super(client, 'wc_delivery'); }
  pending(): Promise<string[]> {
    return this.transaction('initial_pending', undefined, undefined, async tx => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT app_api.initial_pending() AS id`;
      if (rows.length>20 || rows.some(row => typeof row.id !== 'string' || !uuid.test(row.id))) return unavailable();
      return rows.map(row => row.id);
    });
  }
  claim(id: string, lease: string): Promise<SealedInitialMail | null> {
    if (!uuid.test(id) || !uuid.test(lease)) return Promise.reject(new Error('INITIAL_REFERENCE_INVALID'));
    return this.transaction('initial_claim', undefined, undefined, async tx => {
      const rows = await tx.$queryRaw<Array<{ result: unknown }>>`SELECT app_api.initial_claim(${id}::uuid,${lease}::uuid) AS result`;
      if (rows.length !== 1) return unavailable();
      if (rows[0]?.result === null) return null;
      const value = object(rows[0]?.result);
      if (typeof value.payload !== 'string' || !/^(?:[0-9a-f]{2}){1,4096}$/.test(value.payload)
        || typeof value.nonce !== 'string' || !/^[0-9a-f]{24}$/.test(value.nonce)
        || typeof value.tag !== 'string' || !/^[0-9a-f]{32}$/.test(value.tag)) return unavailable();
      return { payload: value.payload,nonce: value.nonce,tag: value.tag };
    });
  }
  async finish(id: string, lease: string, accepted: boolean): Promise<void> {
    if (!uuid.test(id) || !uuid.test(lease)) throw new Error('INITIAL_REFERENCE_INVALID');
    await this.transaction('initial_finish', undefined, undefined, async tx => {
      await tx.$queryRaw`SELECT app_api.initial_finish(${id}::uuid,${lease}::uuid,${accepted}::boolean)::text AS result`;
    });
  }
}
