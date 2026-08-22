import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';

import { createPool } from '../../src/db/connection.js';
import { runMigrations } from '../../src/db/migrations.js';

try {
  process.loadEnvFile();
} catch {
  // Sin archivo .env: se usan las variables de entorno del sistema (CI).
}

export interface TestDb {
  pool: Pool;
  close: () => Promise<void>;
}

// Neon expone dos endpoints por proyecto: el pooled (host con sufijo -pooler,
// detrás de PgBouncer) y el directo. El pooled rechaza los parámetros de
// arranque de Postgres, y el aislamiento por esquema depende de uno
// (search_path), así que los tests tienen que ir por el directo.
//
// La app en producción sigue usando el que le pasen por DATABASE_URL: ahí el
// pooled es lo que conviene, porque no fija search_path. Esto solo reescribe
// la cadena de los tests, y contra un Postgres que no sea Neon no cambia nada.
//
// El reemplazo se limita al host (entre el último @ y el / o ? siguiente) para
// no tocar nunca la contraseña.
function endpointDirecto(connectionString: string): string {
  return connectionString.replace(
    /@([^@/?]+)(?=[/?]|$)/,
    (_match, host: string) => `@${host.replace('-pooler.', '.')}`,
  );
}

// Postgres no tiene equivalente al ':memory:' de SQLite, así que el
// aislamiento se consigue con un esquema propio por archivo de test: se crea
// al empezar, las migraciones arman las tablas adentro y se borra entero al
// terminar. Los archivos pueden correr en paralelo sin pisarse.
//
// El esquema se crea una vez por archivo y no por test porque cada corrida de
// migraciones son cuatro transacciones de DDL contra una base remota; entre
// test y test alcanza con vaciar las tablas.
export async function createTestDb(): Promise<TestDb> {
  const connectionString = process.env.DATABASE_URL_TEST;
  if (!connectionString) {
    throw new Error(
      'Falta DATABASE_URL_TEST: los tests necesitan una base Postgres aparte (ver .env.example)',
    );
  }

  // Solo hexadecimal y guiones bajos: es un identificador válido sin comillas
  // y no puede inyectar nada al interpolarse (los nombres de objeto no se
  // pueden parametrizar con $1).
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const pool = createPool(endpointDirecto(connectionString), schema);

  await pool.query(`CREATE SCHEMA ${schema}`);
  await runMigrations(pool);

  return {
    pool,
    async close() {
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.end();
    },
  };
}

// Deja las tablas vacías entre tests. RESTART IDENTITY reinicia los contadores
// de id, porque hay tests que esperan que el primer usuario registrado sea el
// id 1. CASCADE es necesario por las foreign keys entre las tablas.
export async function resetTables(pool: Pool): Promise<void> {
  await pool.query(
    `TRUNCATE users, groups, group_members, expenses, expense_splits, settlements
     RESTART IDENTITY CASCADE`,
  );
}
