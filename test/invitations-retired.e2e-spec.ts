import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';

describe('invitaciones retiradas del AppModule real, sin PG/Redis/SMTP',()=>{
  let app:INestApplication;
  beforeAll(async()=>{
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    app=module.createNestApplication({logger:false,bodyParser:false});configureApp(app);await app.init();
  });
  afterAll(async()=>{await app?.close();});
  const id='11111111-1111-4111-8111-111111111111';
  it.each(['/auth/invitations/accept-new','/auth/invitations/accept',
    `/platform/companies/${id}/initial-invitation`,`/platform/companies/${id}/initial-invitation/resend`])('no expone %s ni acepta un body para efectos de alta',async route=>{
    await request(app.getHttpServer()).post(`/api${route}`).send({invitationToken:'synthetic',password:'SyntheticOnly!'}).expect(404);
    await request(app.getHttpServer()).post(`/api${route.toUpperCase()}/`).set('Authorization','Bearer synthetic').send({}).expect(404);
  });
  it('conserva health público',async()=>{await request(app.getHttpServer()).get('/api/health').expect(200);});
});
