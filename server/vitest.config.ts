import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // La base dejó de ser un archivo local: cada consulta es una ida y vuelta
    // por red hasta Postgres. Los valores por omisión de vitest (5s por test,
    // 10s por hook) alcanzaban con SQLite en memoria y ahora se quedan cortos,
    // sobre todo en el hook que crea el esquema y corre las migraciones.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
