import type { Pool } from 'pg';

import { isUniqueViolation, UniqueViolationError } from './errors.js';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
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
