import { randomUUID } from 'node:crypto';
import type { Principal } from '../auth/crypto.js';
import { hashPassword, verifyPassword } from '../auth/crypto.js';
import { AuthError, unavailable } from '../auth/errors.js';
import { canonicalEmail, newPasswordValid, uuid, validUnicode } from '../auth/input.js';
import { InitialAccessCrypto } from './crypto.js';
import type { AccessReceipt, InitialAccessPort, InitialChangeGrant } from './ports.js';

export const initialAccessTiming = { credentialHours: 24, changeMinutes: 15, resendSeconds: 60, emissionsPerHour: 3 } as const;
export interface InitialAccessLimits {
  checkLoginFailures(key: string): Promise<void>;
  consume(scope: 'login-ip' | 'login-failure' | 'initial-change-ip', key: string): Promise<void>;
}
function invalid(field?: string, code = 'FORMAT'): never {
  throw new AuthError(400, 'VALIDATION_ERROR', 'Revisa los campos enviados.', field ? [{ field, code }] : undefined);
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) return unavailable();
  return value;
}
/**
 * Local application core ONLY, not wired to current login/routes or delivery.
 * Database port must provide transaction/authorization guarantees in ports.ts.
 */
export class InitialAccessService {
  constructor(private readonly port: InitialAccessPort, private readonly limits: InitialAccessLimits,
    private readonly crypto: InitialAccessCrypto, private readonly dummyHash: string) {}
  async prepare(principal: Principal, companyId: string, email: string, resend = false): Promise<AccessReceipt> {
    if (!uuid.test(companyId) || !uuid.test(principal.userId) || !uuid.test(principal.sessionId)) invalid();
    const normalized = canonicalEmail(email); const accessId = randomUUID(); const temporaryPassword = this.crypto.password();
    const passwordHash = await hashPassword(temporaryPassword);
    const result = await this.port.prepare(principal, companyId, { accessId, email: normalized, passwordHash,
      sealedMail: this.crypto.seal(accessId, normalized, temporaryPassword) }, resend);
    if (result.accessId !== accessId) return unavailable();
    // Return a receipt only; no password, user ID, token, plaintext mail or session.
    return { accessId, expiresAt: timestamp(result.expiresAt) };
  }
  async resend(principal: Principal, companyId: string): Promise<AccessReceipt> {
    if (!uuid.test(companyId) || !uuid.test(principal.userId) || !uuid.test(principal.sessionId)) invalid();
    return this.prepare(principal,companyId,await this.port.recipient(principal,companyId),true);
  }
  async login(email: string, password: string, ip: string): Promise<InitialChangeGrant> {
    await this.limits.consume('login-ip', ip);
    const normalized = canonicalEmail(email);
    await this.limits.checkLoginFailures(`${normalized}\0${ip}`);
    const bad = async (): Promise<never> => {
      await this.limits.consume('login-failure', `${normalized}\0${ip}`);
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Credenciales inválidas');
    };
    if (!password || [...password].length > 128 || !validUnicode(password)) return bad();
    return await this.authenticateTemporary(normalized,password) ?? bad();
  }
  /** Called by the shared login coordinator AFTER charging the normal login quotas once. */
  async authenticateTemporary(normalized: string, password: string): Promise<InitialChangeGrant | null> {
    const expected = await this.port.credential(normalized);
    let valid: boolean;
    try { valid = await verifyPassword(expected?.passwordHash ?? this.dummyHash, password); } catch { return unavailable(); }
    if (!expected || !valid) return null;
    if (!uuid.test(expected.accessId)) return unavailable();
    const changeToken = this.crypto.changeToken();
    const grant = await this.port.consume(normalized, expected, this.crypto.changeHash(changeToken));
    if (!grant) return null;
    return { action: 'CHANGE_INITIAL_PASSWORD', changeToken, expiresAt: timestamp(grant.expiresAt) };
  }
  async complete(email: string, changeToken: string, password: string, ip: string): Promise<void> {
    // A dedicated throttle namespace prevents initial-change attempts draining recovery quotas.
    await this.limits.consume('initial-change-ip', ip);
    const normalized = canonicalEmail(email);
    if (!/^[A-Za-z0-9_-]{43}$/.test(changeToken)) invalid('changeToken');
    if (!newPasswordValid(password)) invalid('password', 'PASSWORD_POLICY');
    const accepted = await this.port.complete(normalized, this.crypto.changeHash(changeToken), await hashPassword(password));
    if (!accepted) throw new AuthError(400, 'INVALID_INITIAL_ACCESS', 'Acceso inicial inválido o vencido. Contacta al administrador de plataforma.');
  }
}
