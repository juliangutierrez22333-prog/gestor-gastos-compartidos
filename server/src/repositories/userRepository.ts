import type { Pool } from 'pg';

import { isUniqueViolation, UniqueViolationError } from './errors.js';

// email y password_hash son nulos en las cuentas creadas desde WhatsApp, que
// se identifican por teléfono. La restricción users_identidad_check garantiza
// que al menos uno de email o phone esté presente en toda fila.
export interface UserRow {
  id: number;
  email: string | null;
  password_hash: string | null;
  phone: string | null;
  name: string;
  created_at: string;
}

export class UserRepository {
  constructor(private readonly db: Pool) {}

  async create(email: string, name: string, passwordHash: string): Promise<UserRow> {
    let rows: UserRow[];
    try {
      // RETURNING devuelve la fila insertada en la misma consulta: reemplaza al
      // par INSERT + SELECT que hacía falta con lastInsertRowid en SQLite.
      ({ rows } = await this.db.query<UserRow>(
        'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING *',
        [email, name, passwordHash],
      ));
    } catch (error) {
      // idx_users_email_lower es el árbitro final de la unicidad del email: si
      // dos registros simultáneos pasan el chequeo previo del servicio, el
      // segundo se entera acá. Se traduce a un error de esta capa para que el
      // servicio pueda distinguirlo sin conocer los códigos de Postgres.
      if (isUniqueViolation(error)) {
        throw new UniqueViolationError(error.constraint, { cause: error });
      }
      throw error;
    }

    const user = rows[0];
    if (!user) {
      throw new Error('No se pudo leer el usuario recién creado');
    }
    return user;
  }

  // Cuenta sin email ni contraseña: existe solo en WhatsApp. Puede cargar
  // gastos y aparecer en los balances, pero no puede iniciar sesión en la web.
  async createWithPhone(phone: string, name: string): Promise<UserRow> {
    let rows: UserRow[];
    try {
      ({ rows } = await this.db.query<UserRow>(
        'INSERT INTO users (phone, name) VALUES ($1, $2) RETURNING *',
        [phone, name],
      ));
    } catch (error) {
      // Dos mensajes del mismo número llegando a la vez: el índice único de
      // phone desempata y el servicio decide qué hacer con el perdedor.
      if (isUniqueViolation(error)) {
        throw new UniqueViolationError(error.constraint, { cause: error });
      }
      throw error;
    }

    const user = rows[0];
    if (!user) {
      throw new Error('No se pudo leer el usuario recién creado');
    }
    return user;
  }

  async findByPhone(phone: string): Promise<UserRow | undefined> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE phone = $1', [phone]);
    return rows[0];
  }

  async findByEmail(email: string): Promise<UserRow | undefined> {
    // lower() de los dos lados: reproduce el COLLATE NOCASE que tenía la
    // columna en SQLite y coincide con idx_users_email_lower, así que la
    // búsqueda sigue usando el índice en vez de recorrer la tabla.
    const { rows } = await this.db.query<UserRow>(
      'SELECT * FROM users WHERE lower(email) = lower($1)',
      [email],
    );
    return rows[0];
  }

  async findById(id: number): Promise<UserRow | undefined> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0];
  }

  // Varios usuarios en una consulta. Lo usa el cálculo de balances para
  // resolver los nombres de ex-miembros sin disparar una consulta por cada uno.
  async findByIds(ids: number[]): Promise<UserRow[]> {
    if (ids.length === 0) {
      return [];
    }
    const { rows } = await this.db.query<UserRow>(
      'SELECT * FROM users WHERE id = ANY($1::integer[])',
      [ids],
    );
    return rows;
  }
}
