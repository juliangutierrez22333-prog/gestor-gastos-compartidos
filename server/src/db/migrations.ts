import type { Pool } from 'pg';

interface Migration {
  id: number;
  name: string;
  up: string;
}

// Identificador arbitrario pero fijo para el lock consultivo: dos instancias
// arrancando a la vez (un redeploy con solapamiento) correrían las migraciones
// en paralelo y chocarían al crear la misma tabla. La segunda espera acá y
// después encuentra todo aplicado.
const MIGRATION_LOCK_ID = 4_281_907;

// Las migraciones son append-only: una migración ya aplicada nunca se edita,
// los cambios de esquema posteriores se agregan como una migración nueva.
const migrations: Migration[] = [
  {
    id: 1,
    name: 'create-users',
    up: `
      CREATE TABLE users (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        email text NOT NULL,
        password_hash text NOT NULL,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      -- En SQLite la unicidad case-insensitive salía de COLLATE NOCASE sobre
      -- la columna; el equivalente en Postgres es un índice único sobre la
      -- expresión. Las búsquedas por email deben usar lower() para poder
      -- aprovecharlo.
      CREATE UNIQUE INDEX idx_users_email_lower ON users (lower(email));
    `,
  },
  {
    id: 2,
    name: 'create-groups',
    up: `
      CREATE TABLE groups (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        name text NOT NULL,
        created_by integer NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      -- La clave primaria compuesta hace imposible la membresía duplicada.
      CREATE TABLE group_members (
        group_id integer NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id integer NOT NULL REFERENCES users(id),
        joined_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, user_id)
      );

      -- "Mis grupos" busca por user_id, que no es prefijo de la PK compuesta.
      CREATE INDEX idx_group_members_user ON group_members(user_id);
    `,
  },
  {
    id: 3,
    name: 'create-expenses',
    up: `
      CREATE TABLE expenses (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        group_id integer NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        paid_by integer NOT NULL REFERENCES users(id),
        description text NOT NULL,
        amount_cents integer NOT NULL CHECK (amount_cents > 0),
        expense_date date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX idx_expenses_group ON expenses(group_id);

      -- Cuánto le corresponde a cada participante de un gasto. Un monto 0 es
      -- válido: aparece al repartir montos menores que la cantidad de personas.
      CREATE TABLE expense_splits (
        expense_id integer NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        user_id integer NOT NULL REFERENCES users(id),
        amount_cents integer NOT NULL CHECK (amount_cents >= 0),
        PRIMARY KEY (expense_id, user_id)
      );
    `,
  },
  {
    id: 4,
    name: 'create-settlements',
    up: `
      -- Pagos reales entre miembros para saldar deudas. Concepto distinto de
      -- un gasto compartido: transferencia directa de una persona a otra.
      CREATE TABLE settlements (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        group_id integer NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        from_user integer NOT NULL REFERENCES users(id),
        to_user integer NOT NULL REFERENCES users(id),
        amount_cents integer NOT NULL CHECK (amount_cents > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (from_user <> to_user)
      );

      CREATE INDEX idx_settlements_group ON settlements(group_id);
    `,
  },
  {
    id: 5,
    name: 'identidad-por-telefono',
    up: `
      -- Hasta acá la identidad era el email y toda cuenta tenía contraseña.
      -- El bot de WhatsApp suma personas que solo existen como número: Twilio
      -- ya verificó que controlan ese teléfono, que es más de lo que la app
      -- verifica hoy de un email. Pueden cargar gastos y aparecer en los
      -- balances, pero no entran a la web porque no tienen credenciales.
      ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
      ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
      ALTER TABLE users ADD COLUMN phone text;

      -- En Postgres los NULL no chocan entre sí en un índice único, así que
      -- esto no impide que haya muchas cuentas sin teléfono.
      CREATE UNIQUE INDEX idx_users_phone ON users (phone);

      -- Una fila sin ningún identificador no sería alcanzable por nadie.
      ALTER TABLE users ADD CONSTRAINT users_identidad_check
        CHECK (email IS NOT NULL OR phone IS NOT NULL);

      -- Si hay email hay login por web, y un login sin hash contra el que
      -- comparar sería una cuenta imposible de usar.
      ALTER TABLE users ADD CONSTRAINT users_password_check
        CHECK (email IS NULL OR password_hash IS NOT NULL);
    `,
  },
  {
    id: 6,
    name: 'create-invitations',
    up: `
      -- Códigos para sumarse a un grupo sin que alguien te agregue por email.
      -- Son reutilizables hasta que vencen: la gente los comparte en el chat
      -- del grupo, que es como se usan en la práctica. El control de quién
      -- entra queda en el vencimiento, no en un solo uso.
      CREATE TABLE invitations (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        group_id integer NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        code text NOT NULL UNIQUE,
        created_by integer NOT NULL REFERENCES users(id),
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX idx_invitations_group ON invitations(group_id);
    `,
  },
];

export async function runMigrations(pool: Pool): Promise<void> {
  // Todo el proceso corre sobre un único cliente, porque el lock consultivo
  // es a nivel de sesión y hay que tomarlo y soltarlo en la misma conexión.
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          id integer PRIMARY KEY,
          name text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        );
      `);

      const { rows } = await client.query<{ id: number }>('SELECT id FROM schema_migrations');
      const applied = new Set(rows.map((row) => row.id));

      for (const migration of migrations) {
        if (applied.has(migration.id)) continue;

        // Postgres soporta DDL transaccional: si la migración falla a la
        // mitad, el ROLLBACK deshace también las tablas ya creadas y el
        // esquema no queda en un estado intermedio.
        await client.query('BEGIN');
        try {
          await client.query(migration.up);
          await client.query('INSERT INTO schema_migrations (id, name) VALUES ($1, $2)', [
            migration.id,
            migration.name,
          ]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
    } finally {
      // Imprescindible: release() devuelve la conexión al pool sin cerrarla,
      // así que un lock de sesión sin soltar dejaría bloqueadas para siempre
      // las migraciones de cualquier otra instancia.
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.release();
  }
}
