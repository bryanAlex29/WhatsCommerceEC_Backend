import nodemailer from 'nodemailer';
import { canonicalEmail } from '../auth/input.js';
import { GmailApiMailer, type GmailCredentials, type GmailFetch } from '../auth/gmail-api-mailer.js';
import type { InitialAccessMailer } from './delivery.js';

export function initialAccessMessage(email: string, password: string) {
  if (canonicalEmail(email) !== email || !/^A![A-Za-z0-9_-]{43}$/.test(password)) throw new Error('INITIAL_MAIL_INVALID');
  return { subject: 'Acceso inicial a WhatsCommerce EC',
    text: `Se ha preparado tu acceso empresarial a WhatsCommerce EC.\n\nCorreo de acceso: ${email}\nContraseña temporal: ${password}\n\nIngresa en la aplicación y establece tu contraseña definitiva. Esta contraseña temporal caduca 24 horas después de su emisión y solo permite iniciar el cambio una vez. Si recibiste otra, utiliza la más reciente.\n\nTu empresa se activará al completar el cambio. No compartas esta contraseña. Si no reconoces este acceso, contacta al administrador de plataforma.` };
}
export function initialAccessMime(sender: string, email: string, password: string): string {
  if (canonicalEmail(sender) !== sender) throw new Error('INITIAL_MAIL_INVALID');
  const message = initialAccessMessage(email,password);
  const body = Buffer.from(message.text,'utf8').toString('base64').match(/.{1,76}/g)!.join('\r\n');
  return [`From: WhatsCommerce EC <${sender}>`,`To: ${email}`,`Subject: =?UTF-8?B?${Buffer.from(message.subject).toString('base64')}?=`,
    'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','Auto-Submitted: auto-generated','',body,''].join('\r\n');
}
export function gmailInitialAccessMailer(credentials: GmailCredentials, http?: GmailFetch): InitialAccessMailer {
  const transport = new GmailApiMailer(credentials,http);
  return { send: (email,password) => transport.sendMime(initialAccessMime(credentials.sender,email,password)) };
}
export function smtpInitialAccessMailer(user: string, appPassword: string): InitialAccessMailer {
  if (canonicalEmail(user) !== user) throw new Error('INITIAL_MAIL_INVALID');
  const smtp = nodemailer.createTransport({ host:'smtp.gmail.com',port:465,secure:true,auth:{ user,pass:appPassword },
    tls:{ minVersion:'TLSv1.2',rejectUnauthorized:true },connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,
    disableFileAccess:true,disableUrlAccess:true,logger:false,debug:false });
  return { async send(email,password) {
    const result = await smtp.sendMail({ from:{ name:'WhatsCommerce EC',address:user },to:email,
      ...initialAccessMessage(email,password),headers:{ 'Auto-Submitted':'auto-generated' } });
    return result.accepted.some(address => address.toLowerCase() === email);
  } };
}
