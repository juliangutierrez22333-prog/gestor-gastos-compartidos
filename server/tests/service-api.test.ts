import type express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import type { Expense } from '../src/services/expenseService.js';
import type { GroupMember, GroupSummary } from '../src/services/groupService.js';
import type { Invitation } from '../src/services/invitationService.js';
import { createTestDb, resetTables, type TestDb } from './helpers/testDb.js';

interface AuthBody {
  user: { id: number; email: string | null; name: string };
  token: string;
}

interface LinkBody {
  userId: number;
  groupId: number;
  name: string;
  token: string;
}

const CLAVE = 'clave-de-servicio-para-tests';
const TELEFONO = '+5491123456789';

let app: express.Express;
let db: TestDb;
let ana: { id: number; token: string };
let grupo: GroupSummary;
let codigo: string;

async function crearUsuario(nombre: string): Promise<{ id: number; token: string }> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email: `${nombre}@example.com`, name: nombre, password: 'clave-123456' });
  const body = res.body as AuthBody;
  return { id: body.user.id, token: body.token };
}

// null significa "no mandar el header". No se usa undefined porque pasarlo a
// un parámetro con valor por defecto activa el default, que es justo la clave
// válida: el test de "sin clave" pasaría sin probar nada.
function vincular(body: Record<string, unknown>, clave: string | null = CLAVE) {
  const req = request(app).post('/api/service/link');
  return clave === null ? req.send(body) : req.set('X-Service-Key', clave).send(body);
}

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await resetTables(db.pool);
  app = createApp({ db: db.pool, jwtSecret: 'secreto-de-test', serviceApiKey: CLAVE });
  ana = await crearUsuario('ana');

  const grupoRes = await request(app)
    .post('/api/groups')
    .set('Authorization', `Bearer ${ana.token}`)
    .send({ name: 'Viaje' });
  grupo = (grupoRes.body as { group: GroupSummary }).group;

  const invitacionRes = await request(app)
    .post(`/api/groups/${grupo.id}/invitations`)
    .set('Authorization', `Bearer ${ana.token}`);
  codigo = (invitacionRes.body as { invitation: Invitation }).invitation.code;
});

describe('autenticación de servicio', () => {
  it('rechaza la petición sin la clave con 401', async () => {
    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo }, null);

    expect(res.status).toBe(401);
  });

  it('rechaza una clave incorrecta con 401', async () => {
    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo }, 'clave-equivocada');

    expect(res.status).toBe(401);
  });

  it('sin SERVICE_API_KEY configurada, el router no existe (404)', async () => {
    // Sin bot desplegado no hay razón para exponer la superficie de servicio.
    const sinClave = createApp({ db: db.pool, jwtSecret: 'secreto-de-test' });

    const res = await request(sinClave)
      .post('/api/service/link')
      .set('X-Service-Key', CLAVE)
      .send({ phone: TELEFONO, name: 'Juli', code: codigo });

    expect(res.status).toBe(404);
  });
});

describe('POST /api/service/link', () => {
  it('crea la cuenta por teléfono y la suma al grupo', async () => {
    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo });
    const body = res.body as LinkBody;

    expect(res.status).toBe(201);
    expect(body.groupId).toBe(grupo.id);
    expect(body.name).toBe('Juli');

    const detalle = await request(app)
      .get(`/api/groups/${grupo.id}`)
      .set('Authorization', `Bearer ${ana.token}`);
    const members = (detalle.body as { members: GroupMember[] }).members;
    const juli = members.find((m) => m.id === body.userId);

    expect(juli?.name).toBe('Juli');
    // Cuenta sin email: existe solo en WhatsApp. Y el teléfono no se expone
    // al resto del grupo.
    expect(juli?.email).toBeNull();
    expect(JSON.stringify(members)).not.toContain(TELEFONO);
  });

  it('acepta el código en minúsculas: nadie respeta mayúsculas en WhatsApp', async () => {
    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo.toLowerCase() });

    expect(res.status).toBe(201);
  });

  it('reusar el mismo teléfono devuelve la misma cuenta, sin duplicar', async () => {
    const primera = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo });

    const otroGrupoRes = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${ana.token}`)
      .send({ name: 'Otro viaje' });
    const otroGrupo = (otroGrupoRes.body as { group: GroupSummary }).group;
    const otroCodigoRes = await request(app)
      .post(`/api/groups/${otroGrupo.id}/invitations`)
      .set('Authorization', `Bearer ${ana.token}`);
    const otroCodigo = (otroCodigoRes.body as { invitation: Invitation }).invitation.code;

    // El nombre nuevo se ignora: ya eligió uno y es el que figura en balances.
    const segunda = await vincular({ phone: TELEFONO, name: 'Julián', code: otroCodigo });

    expect((segunda.body as LinkBody).userId).toBe((primera.body as LinkBody).userId);
    expect((segunda.body as LinkBody).name).toBe('Juli');

    const { rows } = await db.pool.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM users WHERE phone = $1',
      [TELEFONO],
    );
    expect(rows[0]?.total).toBe(1);
  });

  it('reenviar el mismo código no falla: es idempotente', async () => {
    await vincular({ phone: TELEFONO, name: 'Juli', code: codigo });
    const segunda = await vincular({ phone: TELEFONO, name: 'Juli', code: codigo });

    expect(segunda.status).toBe(201);
  });

  it('un código inexistente da 404 y no deja cuentas huérfanas', async () => {
    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: 'NOEXISTE' });

    expect(res.status).toBe(404);

    const { rows } = await db.pool.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM users WHERE phone = $1',
      [TELEFONO],
    );
    expect(rows[0]?.total).toBe(0);
  });

  it('un código vencido da 404', async () => {
    await db.pool.query(
      `INSERT INTO invitations (group_id, code, created_by, expires_at)
       VALUES ($1, 'VENCIDO3', $2, now() - interval '1 second')`,
      [grupo.id, ana.id],
    );

    const res = await vincular({ phone: TELEFONO, name: 'Juli', code: 'VENCIDO3' });

    expect(res.status).toBe(404);
  });

  it('rechaza un teléfono que no está en formato E.164 con 400', async () => {
    const res = await vincular({ phone: 'whatsapp:+5491123456789', name: 'Juli', code: codigo });

    expect(res.status).toBe(400);
  });

  it('rechaza un nombre vacío con 400', async () => {
    const res = await vincular({ phone: TELEFONO, name: '   ', code: codigo });

    expect(res.status).toBe(400);
  });
});

describe('el token emitido sirve para la API normal', () => {
  // Es el punto del diseño: el bot no tiene un camino propio para guardar
  // gastos, usa el mismo endpoint que la web con un token acotado al usuario.
  it('permite registrar un gasto con POST /api/groups/:id/expenses', async () => {
    const link = (await vincular({ phone: TELEFONO, name: 'Juli', code: codigo }))
      .body as LinkBody;

    const res = await request(app)
      .post(`/api/groups/${link.groupId}/expenses`)
      .set('Authorization', `Bearer ${link.token}`)
      .send({
        description: 'Cena',
        amountCents: 10000,
        paidBy: link.userId,
        splitAmong: [link.userId, ana.id],
      });
    const expense = (res.body as { expense: Expense }).expense;

    expect(res.status).toBe(201);
    expect(expense.paidBy).toBe(link.userId);
    expect(expense.splits.map((s) => s.amountCents)).toEqual([5000, 5000]);
  });

  it('el token no da acceso a grupos donde la persona no es miembro', async () => {
    const link = (await vincular({ phone: TELEFONO, name: 'Juli', code: codigo }))
      .body as LinkBody;

    const ajenoRes = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${ana.token}`)
      .send({ name: 'Grupo ajeno' });
    const ajeno = (ajenoRes.body as { group: GroupSummary }).group;

    const res = await request(app)
      .get(`/api/groups/${ajeno.id}/expenses`)
      .set('Authorization', `Bearer ${link.token}`);

    expect(res.status).toBe(404);
  });
});

describe('POST /api/service/tokens', () => {
  it('emite un token para un usuario ya vinculado', async () => {
    const link = (await vincular({ phone: TELEFONO, name: 'Juli', code: codigo }))
      .body as LinkBody;

    const res = await request(app)
      .post('/api/service/tokens')
      .set('X-Service-Key', CLAVE)
      .send({ userId: link.userId });
    const { token } = res.body as { token: string };

    expect(res.status).toBe(200);

    const perfil = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect((perfil.body as { user: { id: number } }).user.id).toBe(link.userId);
  });

  it('devuelve 404 para un usuario inexistente', async () => {
    const res = await request(app)
      .post('/api/service/tokens')
      .set('X-Service-Key', CLAVE)
      .send({ userId: 999999 });

    expect(res.status).toBe(404);
  });

  it('rechaza la petición sin la clave de servicio con 401', async () => {
    const res = await request(app).post('/api/service/tokens').send({ userId: ana.id });

    expect(res.status).toBe(401);
  });
});
