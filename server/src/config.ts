// Carga .env si existe (soporte nativo de Node >= 20.12, sin dotenv).
try {
  process.loadEnvFile();
} catch {
  // Sin archivo .env: se usan las variables de entorno del sistema.
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name} (ver .env.example)`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  // Cadena de conexión de Postgres (Neon, Supabase o una instancia local).
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  // Opcional: ruta al build del cliente para servirlo desde Express (prod).
  clientDist: process.env.CLIENT_DIST,
  // Opcional: clave compartida con el bot de WhatsApp. Sin ella, /api/service
  // no se monta y la app funciona igual, solo sin bot.
  serviceApiKey: process.env.SERVICE_API_KEY,
};
