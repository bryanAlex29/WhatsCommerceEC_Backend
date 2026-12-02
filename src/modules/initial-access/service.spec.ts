import { randomBytes } from 'node:crypto';
import { jest } from '@jest/globals';
import { AccessTokens, hashPassword, verifyPassword } from '../auth/crypto.js';
import { AuthError } from '../auth/errors.js';
import { InitialAccessCrypto } from './crypto.js';
import { InitialAccessService, initialAccessTiming, type InitialAccessLimits } from './service.js';
import type { InitialAccessPort } from './ports.js';

const companyId = '11111111-1111-4111-8111-111111111111';
const accessId = '22222222-2222-4222-8222-222222222222';
const principal = { userId: companyId, sessionId: accessId };
const email = 'responsable@example.test'; const expiresAt = '2026-12-03T12:00:00.000Z';
let dummyHash: string; let passwordHash: string;
const temporary = `A!${'a'.repeat(43)}`;
beforeAll(async () => { dummyHash = await hashPassword('DummyPassword!'); passwordHash = await hashPassword(temporary); });
function fixture() {
  const port: jest.Mocked<InitialAccessPort> = {
    recipient: jest.fn<InitialAccessPort['recipient']>().mockResolvedValue(email),
    prepare: jest.fn<InitialAccessPort['prepare']>().mockImplementation(async (_p, _cid, input) => ({ accessId: input.accessId, expiresAt })),
    credential: jest.fn<InitialAccessPort['credential']>().mockResolvedValue({ accessId, passwordHash }),
    consume: jest.fn<InitialAccessPort['consume']>().mockResolvedValue({ expiresAt }),
    complete: jest.fn<InitialAccessPort['complete']>().mockResolvedValue(true),
  };
  const limits: jest.Mocked<InitialAccessLimits> = { consume: jest.fn<InitialAccessLimits['consume']>().mockResolvedValue(undefined),
    checkLoginFailures: jest.fn<InitialAccessLimits['checkLoginFailures']>().mockResolvedValue(undefined) };
  const crypto = new InitialAccessCrypto(randomBytes(32));
  return { port, limits, crypto, service: new InitialAccessService(port, limits, crypto, dummyHash) };
}
describe('Acceso inicial: núcleo local con puerto simulado, sin SQL/SMTP/HTTP', () => {
  it('fija tiempos delegados y no cambia plazos de recuperación', () => {
    expect(initialAccessTiming).toEqual({ credentialHours: 24, changeMinutes: 15, resendSeconds: 60, emissionsPerHour: 3 });
  });
  it('emite solo recibo; secreto únicamente hash/envelope, nunca contraseña en respuesta', async () => {
    const f = fixture(); const result = await f.service.prepare(principal, companyId, ' RESPONSABLE@example.test ');
    const prepared = f.port.prepare.mock.calls[0]![2];
    expect(result).toEqual({ accessId: prepared.accessId, expiresAt });
    expect(prepared.email).toBe(email); expect(prepared.passwordHash).toMatch(/^\$argon2id\$/);
    const opened = f.crypto.open(prepared.accessId, prepared.sealedMail);
    expect(opened.email).toBe(email); expect(await verifyPassword(prepared.passwordHash, opened.temporaryPassword)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(opened.temporaryPassword);
    expect(JSON.stringify(prepared.sealedMail)).not.toContain(opened.temporaryPassword);
  });
  it('reenvío explícito prepara nuevo accessId/envelope, nunca el mismo secreto', async () => {
    const f = fixture(); await f.service.prepare(principal, companyId, email); await f.service.prepare(principal, companyId, email, true);
    const a = f.port.prepare.mock.calls[0]![2]; const b = f.port.prepare.mock.calls[1]![2];
    expect(a.accessId).not.toBe(b.accessId); expect(f.port.prepare.mock.calls[1]![3]).toBe(true);
    expect(f.crypto.open(a.accessId, a.sealedMail).temporaryPassword).not.toBe(f.crypto.open(b.accessId, b.sealedMail).temporaryPassword);
  });
  it('conserva rechazo de autorización/estado/correo existente del futuro puerto', async () => {
    const f = fixture(); f.port.prepare.mockRejectedValueOnce(new AuthError(409, 'ACCESS_EMAIL_ALREADY_USED'));
    await expect(f.service.prepare(principal, companyId, email)).rejects.toMatchObject({ code: 'ACCESS_EMAIL_ALREADY_USED' });
    expect(f.port.complete).not.toHaveBeenCalled();
  });
  it('ingreso temporal solo obtiene acción restringida, no JWT ni sesióncomercial', async () => {
    const f = fixture(); const result = await f.service.login(email, temporary, 'synthetic-ip');
    expect(Object.keys(result).sort()).toEqual(['action', 'changeToken', 'expiresAt']); expect(result.action).toBe('CHANGE_INITIAL_PASSWORD');
    expect(result.changeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(f.port.consume).toHaveBeenCalledWith(email, { accessId, passwordHash }, f.crypto.changeHash(result.changeToken));
    await expect(new AccessTokens(randomBytes(32)).verify(result.changeToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(f.limits.consume).toHaveBeenCalledWith('login-ip', 'synthetic-ip');
    expect(f.limits.checkLoginFailures).toHaveBeenCalledWith(`${email}\0synthetic-ip`);
  });
  it('contraseña incorrecta/correo inexistente/credencial consumida comparten error401', async () => {
    const f = fixture();
    await expect(f.service.login(email, 'WrongPassword!', 'ip')).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    f.port.credential.mockResolvedValueOnce(null);
    await expect(f.service.login(email, temporary, 'ip')).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    f.port.consume.mockResolvedValueOnce(null);
    await expect(f.service.login(email, temporary, 'ip')).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(f.limits.consume.mock.calls.filter(([scope]) => scope === 'login-failure')).toHaveLength(3);
  });
  it('caída de límites falla cerrado antes de consultar credencial', async () => {
    const f = fixture(); f.limits.consume.mockRejectedValueOnce(new AuthError(503, 'SERVICE_TEMPORARILY_UNAVAILABLE'));
    await expect(f.service.login(email, temporary, 'ip')).rejects.toMatchObject({ status: 503 }); expect(f.port.credential).not.toHaveBeenCalled();
  });
  it('cambio definitivo valida política y almacena solo hashes; sin login automático', async () => {
    const f = fixture(); const token = f.crypto.changeToken();
    expect(await f.service.complete(email, token, 'Definitiva!', 'ip')).toBeUndefined();
    const args = f.port.complete.mock.calls[0]!;
    expect(args[0]).toBe(email); expect(args[1]).toBe(f.crypto.changeHash(token)); expect(await verifyPassword(args[2], 'Definitiva!')).toBe(true);
    expect(f.limits.consume).toHaveBeenCalledWith('initial-change-ip', 'ip');
  });
  it.each(['corta!', 'SinSimbolo', 'sinmayuscula!', ' ConEspacio!', 'Abcd!\u0000efgh'])('rechaza clave final inválida %j', async password => {
    const f = fixture(); await expect(f.service.complete(email, f.crypto.changeToken(), password, 'ip')).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(f.port.complete).not.toHaveBeenCalled();
  });
  it('pase rechazado no se reproduce ni activa por cuenta del servicio', async () => {
    const f = fixture(); f.port.complete.mockResolvedValueOnce(false);
    await expect(f.service.complete(email, f.crypto.changeToken(), 'Definitiva!', 'ip')).rejects.toMatchObject({ code: 'INVALID_INITIAL_ACCESS' });
    expect(f.port.complete).toHaveBeenCalledTimes(1);
  });
  it('salida de puerto malformada falla cerrado sin reenviar', async () => {
    const f = fixture(); f.port.prepare.mockResolvedValueOnce({ accessId: companyId, expiresAt });
    await expect(f.service.prepare(principal, companyId, email)).rejects.toMatchObject({ status: 503 });
    f.port.consume.mockResolvedValueOnce({ expiresAt: 'not-a-date' });
    await expect(f.service.login(email, temporary, 'ip')).rejects.toMatchObject({ status: 503 });
  });
});
describe('Cifrado acceso inicial real', () => {
  it('separa propósito, fila y clave; no reutiliza tokens recovery/refresh', () => {
    const crypto = new InitialAccessCrypto(randomBytes(32)); const password = crypto.password(); const envelope = crypto.seal(accessId, email, password);
    expect(crypto.open(accessId, envelope)).toEqual({ email, temporaryPassword: password });
    expect(() => crypto.open(companyId, envelope)).toThrow(); expect(() => new InitialAccessCrypto(randomBytes(32)).open(accessId, envelope)).toThrow();
    const payload = `${envelope.payload.startsWith('00') ? 'ff' : '00'}${envelope.payload.slice(2)}`;
    expect(() => crypto.open(accessId, { ...envelope, payload })).toThrow();
    expect(() => crypto.open(accessId, { ...envelope, nonce: 'bad' })).toThrow();
    expect(() => new InitialAccessCrypto(randomBytes(16))).toThrow();
  });
});
