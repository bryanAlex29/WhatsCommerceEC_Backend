/** Explicit opt-in worker. Configuration comes from the private process environment, never public client env. */
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Queue, Worker } from 'bullmq';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { validateEnvironment } from '../src/config/environment.js';
import type { Environment } from '../src/config/environment.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { uuid } from '../src/modules/auth/input.js';
import { InitialAccessCrypto } from '../src/modules/initial-access/crypto.js';
import { PrismaInitialAccessDeliveryPort } from '../src/modules/initial-access/persistence.js';
import { deliverInitialAccess } from '../src/modules/initial-access/delivery.js';
import { gmailInitialAccessMailer, smtpInitialAccessMailer } from '../src/modules/initial-access/mailer.js';

export async function startInitialAccessWorker(config: Environment) {
  if (!config.INITIAL_ACCESS_ENABLED) throw new Error();
  const pool = new Pool({ connectionString:config.RECOVERY_DELIVERY_DATABASE_URL,max:2,connectionTimeoutMillis:3000,statement_timeout:4000,query_timeout:5000 });
  pool.on('error',() => {});
  const prisma = new PrismaClient({ adapter:new PrismaPg(pool,{ schema:'app_private',onConnectionError:() => {},onPoolError:() => {} }),log:[],errorFormat:'minimal' });
  const port = new PrismaInitialAccessDeliveryPort(prisma);
  const crypto = new InitialAccessCrypto(Buffer.from(config.INITIAL_ACCESS_ENCRYPTION_KEY!,'base64url'));
  const mailer = config.RECOVERY_MAIL_TRANSPORT === 'gmail-api' ? gmailInitialAccessMailer({ sender:config.SMTP_USER!,clientId:config.GMAIL_OAUTH_CLIENT_ID!,
    clientSecret:config.GMAIL_OAUTH_CLIENT_SECRET!,refreshToken:config.GMAIL_OAUTH_REFRESH_TOKEN! }) : smtpInitialAccessMailer(config.SMTP_USER!,config.SMTP_APP_PASSWORD!);
  const redis = new URL(config.REDIS_URL!);
  const connection = { host:redis.hostname,port:Number(redis.port || '6379'),username:redis.username ? decodeURIComponent(redis.username) : undefined,
    password:redis.password ? decodeURIComponent(redis.password) : undefined,db:Number(redis.pathname.slice(1) || '0'),...(redis.protocol === 'rediss:' ? { tls:{} } : {}) };
  const queue = new Queue('wc-initial-access',{ connection });
  const worker = new Worker<{ id:string }>('wc-initial-access',async job => {
    if (typeof job.data?.id !== 'string' || !uuid.test(job.data.id)) return;
    await deliverInitialAccess(job.data.id,port,crypto,mailer);
  },{ connection,concurrency:1 });
  queue.on('error',() => {}); worker.on('error',() => {}); worker.on('failed',() => {});
  let stopping = false; let reconciling = false;
  const reconcile = async () => {
    if (stopping || reconciling) return;
    reconciling = true;
    try { for (const id of await port.pending()) await queue.add('deliver',{ id },{ jobId:id,removeOnComplete:true,removeOnFail:true }); }
    catch { console.error('INITIAL_ACCESS_RECONCILIATION_UNAVAILABLE'); }
    finally { reconciling = false; }
  };
  const timer = setInterval(() => { void reconcile(); },5000);
  const close = async () => {
    if (stopping) return;
    stopping = true; clearInterval(timer); await worker.close(); await queue.close(); await prisma.$disconnect(); await pool.end();
  };
  process.once('SIGINT',() => { void close(); }); process.once('SIGTERM',() => { void close(); });
  await reconcile(); console.log('INITIAL_ACCESS_WORKER_STARTED; no confirma entrega.');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 2) { console.error('INITIAL_ACCESS_WORKER_ARGUMENTS_INVALID'); process.exitCode=1; }
  else await startInitialAccessWorker(validateEnvironment(process.env)).catch(() => { console.error('INITIAL_ACCESS_WORKER_FAILED'); process.exitCode=1; });
}
