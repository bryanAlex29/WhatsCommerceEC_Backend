import { jest } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { InitialAccessCrypto } from './crypto.js';
import { deliverInitialAccess } from './delivery.js';
import type { InitialAccessDeliveryPort } from './ports.js';
import { initialAccessMime, gmailInitialAccessMailer } from './mailer.js';
import type { GmailFetch } from '../auth/gmail-api-mailer.js';

function fixture() {
  const id = randomUUID(); const crypto = new InitialAccessCrypto(randomBytes(32)); const password = crypto.password();
  const sealed = crypto.seal(id,'initial@example.test',password);
  const port: jest.Mocked<InitialAccessDeliveryPort> = {
    pending:jest.fn<InitialAccessDeliveryPort['pending']>().mockResolvedValue([id]),
    claim:jest.fn<InitialAccessDeliveryPort['claim']>().mockResolvedValue(sealed),
    finish:jest.fn<InitialAccessDeliveryPort['finish']>().mockResolvedValue(undefined),
  };
  const mailer = { send:jest.fn<(email:string,password:string) => Promise<boolean>>().mockResolvedValue(true) };
  return { id,crypto,password,sealed,port,mailer };
}
describe('Initial delivery with simulated transport, real AES-GCM; no real email',() => {
  it('uses reference/lease only, finishes with the same lease, not automatic activation',async () => {
    const f = fixture(); await deliverInitialAccess(f.id,f.port,f.crypto,f.mailer);
    expect(f.mailer.send).toHaveBeenCalledWith('initial@example.test',f.password);
    expect(f.port.finish).toHaveBeenCalledWith(f.id,f.port.claim.mock.calls[0]![1],true);
  });
  it('duplicate or obsolete job does not deliver',async () => {
    const f = fixture(); f.port.claim.mockResolvedValue(null);
    await deliverInitialAccess(f.id,f.port,f.crypto,f.mailer);
    expect(f.mailer.send).not.toHaveBeenCalled(); expect(f.port.finish).not.toHaveBeenCalled();
  });
  it('corrupt ciphertext does not deliver, records failure without its details',async () => {
    const f = fixture(); f.port.claim.mockResolvedValue({ ...f.sealed,tag:'0'.repeat(32) });
    await deliverInitialAccess(f.id,f.port,f.crypto,f.mailer);
    expect(f.mailer.send).not.toHaveBeenCalled(); expect(f.port.finish).toHaveBeenCalledWith(f.id,expect.any(String),false);
  });
  it('transport failure is sanitized, finalization failure is not silently swallowed',async () => {
    const f = fixture(); f.mailer.send.mockRejectedValue(new Error('PRIVATE synthetic transport details'));
    await deliverInitialAccess(f.id,f.port,f.crypto,f.mailer);
    expect(f.port.finish).toHaveBeenCalledWith(f.id,expect.any(String),false);
    f.port.finish.mockRejectedValue(new Error('SYNTHETIC_FINALIZATION_UNAVAILABLE'));
    await expect(deliverInitialAccess(f.id,f.port,f.crypto,f.mailer)).rejects.toThrow('SYNTHETIC_FINALIZATION_UNAVAILABLE');
  });
  it('rejects malformed references before accessing outbox',async () => {
    const f = fixture(); await expect(deliverInitialAccess('not-an-id',f.port,f.crypto,f.mailer)).rejects.toThrow(); expect(f.port.claim).not.toHaveBeenCalled();
  });
  it('builds initial-access MIME, not recovery, and rejects header injection',() => {
    const f = fixture(); const mime = initialAccessMime('synthetic@gmail.com','initial@example.test',f.password);
    const parts = mime.split('\r\n\r\n'); const body = Buffer.from(parts[1]!,'base64').toString('utf8');
    expect(body).toContain(f.password); expect(body).toContain('24 horas'); expect(body).not.toContain('código de recuperación');
    expect(() => initialAccessMime('synthetic@gmail.com','initial@example.test\r\nBcc: bad@example.test',f.password)).toThrow();
    expect(() => initialAccessMime('synthetic@gmail.com','initial@example.test','Wrong!')).toThrow();
  });
  it('Gmail initial-access adapter uses fixed send scope transport and purpose-specific MIME',async () => {
    const f = fixture(); const http = jest.fn<GmailFetch>().mockResolvedValueOnce({ ok:true,status:200,
      json:async () => ({ access_token:'synthetic-access-token',token_type:'Bearer',expires_in:3600 }) }).mockResolvedValueOnce({ ok:true,status:200,json:async () => ({ id:'synthetic-id' }) });
    const mailer = gmailInitialAccessMailer({ sender:'synthetic@gmail.com',clientId:'synthetic.apps.googleusercontent.com',clientSecret:'synthetic-secret',refreshToken:'synthetic-refresh' },http);
    expect(await mailer.send('initial@example.test',f.password)).toBe(true);
    expect(http.mock.calls[1]![0]).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    const raw = JSON.parse(http.mock.calls[1]![1].body as string).raw as string;
    expect(Buffer.from(raw,'base64url').toString('utf8')).toBe(initialAccessMime('synthetic@gmail.com','initial@example.test',f.password));
  });
});
