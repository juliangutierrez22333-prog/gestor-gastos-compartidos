import type express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import type { GroupSummary } from '../src/services/groupService.js';
import type { Invitation } from '../src/services/invitationService.js';
import { createTestDb, resetTables, type TestDb } from './helpers/testDb.js';

interface AuthBody {
  user: { id: number; email: string | null; name: string };
  token: string;
}

let app: express.Express;
let db: TestDb;
let ana: { id: number; token: string };
let grupo: GroupSummary;

async function crearUsuario(nombre: string): Promise<{ id: number; token: string }> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email: `${nombre}@example.com`, name: nombre, password: 'clave-123456' });
  const body = res.body as AuthBody;
  return { id: body.user.id, token: body.token };
}

async function crearInvitacion(token: string): Promise<Invitation> {
  const res = await request(app)
    .post(`/api/groups/${grupo.id}/invitations`)
    .set('Authorization', `Bearer ${token}`);
  return (res.body as { invitation: Invitation }).invitation;
}

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await resetTables(db.pool);
  app = createApp({ db: db.pool, jwtSecret: 'secreto-de-test' });
  ana = await crearUsuario('ana');

  const res = await request(app)
    .post('/api/groups')
    .set('Authorization', `Bearer ${ana.token}`)
    .send({ name: 'Depto compartido' });
  grupo = (res.body as { group: GroupSummary }).group;
});

describe('POST /api/groups/:id/invitations', () => {
  it('genera un código para el grupo', async () => {
    const res = await request(app)
      .post(`/api/groups/${grupo.id}/invitations`)
      .set('Authorization', `Bearer ${ana.token}`);
    const invitation = (res.body as { invitation: Invitation }).invitation;

    expect(res.status).toBe(201);
    expect(invitation.groupId).toBe(grupo.id);
    // Alfabeto sin caracteres que se confundan al dictarlo o copiarlo.
    expect(invitation.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(new Date(invitation.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('genera un código distinto en cada llamada', async () => {
    const primero = await crearInvitacion(ana.token);
    const segundo = await crearInvitacion(ana.token);

    expect(primero.code).not.toBe(segundo.code);
  });

  it('cualquier miembro puede generar códigos, no solo el creador', async () => {
    const beto = await crearUsuario('beto');
    await request(app)
      .post(`/api/groups/${grupo.id}/members`)
      .set('Authorization', `Bearer ${ana.token}`)
      .send({ email: 'beto@example.com' });

    const res = await request(app)
      .post(`/api/groups/${grupo.id}/invitations`)
      .set('Authorization', `Bearer ${beto.token}`);

    expect(res.status).toBe(201);
  });

  it('un no-miembro recibe 404, no 403: no se le confirma que el grupo existe', async () => {
    const externo = await crearUsuario('externo');

    const res = await request(app)
      .post(`/api/groups/${grupo.id}/invitations`)
      .set('Authorization', `Bearer ${externo.token}`);

    expect(res.status).toBe(404);
  });

  it('rechaza la petición sin token con 401', async () => {
    const res = await request(app).post(`/api/groups/${grupo.id}/invitations`);

    expect(res.status).toBe(401);
  });
});

describe('GET /api/groups/:id/invitations', () => {
  it('lista solo los códigos vigentes', async () => {
    const vigente = await crearInvitacion(ana.token);
    await db.pool.query(
      `INSERT INTO invitations (group_id, code, created_by, expires_at)
       VALUES ($1, 'VENCIDO2', $2, now() - interval '1 day')`,
      [grupo.id, ana.id],
    );

    const res = await request(app)
      .get(`/api/groups/${grupo.id}/invitations`)
      .set('Authorization', `Bearer ${ana.token}`);
    const invitations = (res.body as { invitations: Invitation[] }).invitations;

    expect(invitations.map((i) => i.code)).toEqual([vigente.code]);
  });

  it('no muestra los códigos de otro grupo', async () => {
    await crearInvitacion(ana.token);

    const otroRes = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${ana.token}`)
      .send({ name: 'Otro grupo' });
    const otroGrupo = (otroRes.body as { group: GroupSummary }).group;

    const res = await request(app)
      .get(`/api/groups/${otroGrupo.id}/invitations`)
      .set('Authorization', `Bearer ${ana.token}`);

    expect((res.body as { invitations: Invitation[] }).invitations).toEqual([]);
  });
});
