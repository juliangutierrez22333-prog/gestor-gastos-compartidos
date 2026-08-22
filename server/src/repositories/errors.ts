import type { DatabaseError } from 'pg';

// SQLSTATE de unique_violation: el código que devuelve Postgres cuando un
// INSERT o UPDATE choca contra un índice o restricción única.
const UNIQUE_VIOLATION = '23505';

// Errores de la capa de persistencia. Viven acá y no en src/errors.ts porque
// ApiError es un error de dominio con código HTTP: traducir uno al otro es
// tarea del servicio, que es el que sabe qué significa el choque en términos
// de negocio. Así las capas de arriba siguen sin conocer códigos de Postgres.
export class UniqueViolationError extends Error {
  constructor(
    public readonly constraint: string | undefined,
    options?: ErrorOptions,
  ) {
    super(`Restricción única violada: ${constraint ?? 'desconocida'}`, options);
    this.name = 'UniqueViolationError';
  }
}

// pg no exporta un type guard propio, y el error llega tipado como unknown
// desde el catch. Se comprueba la forma en vez de usar instanceof para no
// depender de que haya una sola copia del módulo pg cargada.
export function isUniqueViolation(error: unknown): error is DatabaseError {
  return (
    error instanceof Error && (error as Partial<DatabaseError>).code === UNIQUE_VIOLATION
  );
}
