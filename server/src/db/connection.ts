import pg from 'pg';
import type { Pool } from 'pg';

const { Pool: PgPool, types } = pg;

// Por defecto pg convierte las columnas temporales a objetos Date en la zona
// horaria local, lo que cambiaría el formato que la API viene exponiendo desde
// que la base era SQLite. Estos dos parsers preservan ese contrato: ISO 8601 en
// UTC para las marcas de tiempo y el 'YYYY-MM-DD' crudo para las fechas de
// gasto (que son fechas civiles, sin hora ni zona: convertirlas a Date las
// correría un día según el huso del servidor).
types.setTypeParser(types.builtins.TIMESTAMPTZ, (value) => new Date(value).toISOString());
types.setTypeParser(types.builtins.DATE, (value) => value);

const HOSTS_LOCALES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function esLocal(connectionString: string): boolean {
  try {
    return HOSTS_LOCALES.has(new URL(connectionString).hostname);
  } catch {
    // Cadena que no parsea: ante la duda se la trata como remota, que es la
    // opción que exige TLS.
    return false;
  }
}

// pg fusiona la cadena de conexión POR ENCIMA de las opciones explícitas
// (connection-parameters.js hace Object.assign({}, config, parse(cadena))), así
// que pasar `ssl` como opción del pool no serviría de nada cuando la cadena
// trae sslmode. La única forma determinista de fijar el modo es reescribir la
// propia cadena.
//
// verify-full es el modo que valida la cadena de certificación y además que el
// hostname coincida. Con `require` pg hoy verifica igual, pero emite un aviso
// de deprecación porque en libpq ese modo significa "cifrar sin verificar";
// dejarlo explícito evita depender de cuál de las dos semánticas aplica.
function normalizarSslmode(connectionString: string): string {
  const corte = connectionString.indexOf('?');
  const base = corte === -1 ? connectionString : connectionString.slice(0, corte);
  const params = new URLSearchParams(corte === -1 ? '' : connectionString.slice(corte + 1));

  // En local (Docker o Postgres nativo) no hay TLS que verificar.
  params.set('sslmode', esLocal(base) ? 'disable' : 'verify-full');

  return `${base}?${params.toString()}`;
}

// schema fija el search_path de todas las conexiones del pool. Lo usan los
// tests, que aíslan cada archivo en un esquema propio; en producción se omite
// y se trabaja sobre 'public'.
export function createPool(connectionString: string, schema?: string): Pool {
  return new PgPool({
    connectionString: normalizarSslmode(connectionString),
    ...(schema === undefined ? {} : { options: `-c search_path=${schema}` }),
    // Los planes gratuitos de Neon y Supabase limitan las conexiones
    // simultáneas; un pool chico deja margen para migraciones y para el bot.
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}
