import type { Principal } from '../auth/crypto.js';

/** A dedicated encrypted outbox envelope: not a recovery/invitation payload. */
export interface SealedInitialMail { payload: string; nonce: string; tag: string }
export interface AccessReceipt { accessId: string; expiresAt: string }
export interface TemporaryCredential { accessId: string; passwordHash: string }
export interface InitialChangeGrant {
  action: 'CHANGE_INITIAL_PASSWORD'; changeToken: string; expiresAt: string;
}
export interface PreparedAccess {
  accessId: string; email: string; passwordHash: string; sealedMail: SealedInitialMail;
}
export interface InitialAccessDeliveryPort {
  pending(): Promise<string[]>;
  claim(id: string, lease: string): Promise<SealedInitialMail | null>;
  finish(id: string, lease: string, accepted: boolean): Promise<void>;
}
/**
 * Persistence obligations, NOT implemented by these types:
 * - prepare: authorize current PLATFORM_ADMIN/session, company PENDING only,
 *   unique normalized email across reservations AND identities, reject existing
 *   identity without overwriting it; no company activation or membership yet.
 * - prepare/resend: 60s minimum and 3 issuances/hour in PostgreSQL, atomic with
 *   encrypted durable email. Resend invalidates prior password, grants and mail.
 * - credential: minimal auth projection only; never expose via public HTTP.
 * - consume: lock/recheck exact accessId + expected hash/current generation,
 *   ACTIVE initial credential, expiry, company PENDING, no existing identity;
 *   consume password and store only change-token hash. Grant expires at minimum
 *   of original credential expiry and now+15min. No ordinary session/JWT.
 * - complete: current grant/company rechecked, account + unique membership +
 *   password + grant consumption + initial activation in ONE transaction.
 *   Concurrent use may succeed only once; SUSPENDED must never activate.
 */
export interface InitialAccessPort {
  recipient(principal: Principal, companyId: string): Promise<string>;
  prepare(principal: Principal, companyId: string, input: PreparedAccess, resend: boolean): Promise<AccessReceipt>;
  credential(email: string): Promise<TemporaryCredential | null>;
  consume(email: string, expected: TemporaryCredential, changeHash: string): Promise<{ expiresAt: string } | null>;
  complete(email: string, changeHash: string, passwordHash: string): Promise<boolean>;
}
