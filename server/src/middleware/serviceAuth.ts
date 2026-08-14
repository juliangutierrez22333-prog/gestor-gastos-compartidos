import { timingSafeEqual } from 'node:crypto';

import type { RequestHandler } from 'express';

import { ApiError } from '../errors.js';

// Autenticación máquina a máquina para el bot de WhatsApp. No hay usuario
// detrás de estas peticiones: el bot prueba que es él con una clave compartida
// y después pide un token acotado a la persona en cuyo nombre va a actuar.
//
// La clave nunca sale del servidor de cada lado, así que alcanza con una
// comparación de igualdad; lo que no alcanza es compararla con === , porque
// eso corta en el primer byte distinto y filtra la clave carácter por carácter
// midiendo cuánto tarda la respuesta.
export function requireServiceKey(expectedKey: string): RequestHandler {
  const esperada = Buffer.from(expectedKey, 'utf8');

  return (req, _res, next) => {
    const recibida = Buffer.from(req.get('x-service-key') ?? '', 'utf8');
    // timingSafeEqual exige buffers del mismo largo. Comparar los largos antes
    // no filtra nada útil: el atacante ya controla el largo de lo que manda.
    const valida = recibida.length === esperada.length && timingSafeEqual(recibida, esperada);

    if (!valida) {
      throw ApiError.unauthorized('Clave de servicio inválida');
    }
    next();
  };
}
