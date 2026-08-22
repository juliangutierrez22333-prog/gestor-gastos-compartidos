import type { RequestHandler } from 'express';
import { z } from 'zod';

import type { AccountLinkService } from '../services/accountLinkService.js';
import type { AuthService } from '../services/authService.js';

// E.164: el "+" seguido del país y hasta 15 dígitos en total. Twilio entrega
// el número como "whatsapp:+549...", y quitarle ese prefijo es tarea del bot:
// el gestor no tiene por qué conocer el formato de un proveedor de mensajería.
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, 'El teléfono debe estar en formato E.164, por ejemplo +5491123456789');

export const linkSchema = z.object({
  phone: phoneSchema,
  name: z.string().trim().min(1, 'El nombre es obligatorio').max(100),
  // Se normaliza a mayúsculas porque el alfabeto de los códigos lo es y nadie
  // respeta las mayúsculas al escribir por WhatsApp.
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, 'El código es obligatorio')
    .max(32),
});

export const issueTokenSchema = z.object({
  userId: z.number().int().positive(),
});

interface ServiceController {
  link: RequestHandler;
  issueToken: RequestHandler;
}

export function createServiceController(
  links: AccountLinkService,
  auth: AuthService,
): ServiceController {
  return {
    // Vincula un teléfono con un grupo canjeando un código. Devuelve además un
    // token para que el bot pueda cargar el primer gasto sin otra ida y vuelta.
    link: async (req, res) => {
      const input = req.body as z.infer<typeof linkSchema>;
      const { userId, groupId, name } = await links.linkByCode(input);
      const token = await auth.issueTokenFor(userId);

      res.status(201).json({ userId, groupId, name, token });
    },

    // Token para un número que el bot ya tiene vinculado. Los tokens duran dos
    // horas, así que el bot pide uno nuevo cuando el anterior vence en vez de
    // guardarlo para siempre.
    issueToken: async (req, res) => {
      const { userId } = req.body as z.infer<typeof issueTokenSchema>;
      res.json({ token: await auth.issueTokenFor(userId) });
    },
  };
}
