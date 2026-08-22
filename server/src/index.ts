import path from 'node:path';

import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db/connection.js';
import { runMigrations } from './db/migrations.js';

const pool = createPool(config.databaseUrl);

// Las migraciones corren antes de aceptar tráfico: si el esquema no queda
// listo es preferible no arrancar, en lugar de servir peticiones contra
// tablas que todavía no existen.
await runMigrations(pool);

const app = createApp({
  db: pool,
  jwtSecret: config.jwtSecret,
  clientDist: config.clientDist ? path.resolve(config.clientDist) : undefined,
  serviceApiKey: config.serviceApiKey,
});

const server = app.listen(config.port, () => {
  console.log(`API escuchando en http://localhost:${config.port}`);
});

// Cierre ordenado. Al desplegar, la plataforma manda SIGTERM y mata el
// proceso poco después: sin esto las conexiones del pool quedarían colgadas
// del lado del proveedor, que en los planes gratuitos las limita.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
  });
}
