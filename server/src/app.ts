import path from 'node:path';

import express from 'express';
import type { Pool } from 'pg';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import { ApiError } from './errors.js';
import { errorHandler } from './middleware/errorHandler.js';
import { ExpenseRepository } from './repositories/expenseRepository.js';
import { GroupRepository } from './repositories/groupRepository.js';
import { InvitationRepository } from './repositories/invitationRepository.js';
import { SettlementRepository } from './repositories/settlementRepository.js';
import { UserRepository } from './repositories/userRepository.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createGroupRouter } from './routes/groupRoutes.js';
import { createServiceRouter } from './routes/serviceRoutes.js';
import { AccountLinkService } from './services/accountLinkService.js';
import { AuthService } from './services/authService.js';
import { BalanceService } from './services/balanceService.js';
import { ExpenseService } from './services/expenseService.js';
import { GroupService } from './services/groupService.js';
import { InvitationService } from './services/invitationService.js';

export interface AppDependencies {
  // El pool ya debe tener las migraciones aplicadas: createApp no las corre
  // para no volverse async y poder seguir usándose directo con supertest.
  db: Pool;
  jwtSecret: string;
  // Límite de intentos para register/login. false lo desactiva (tests que
  // necesitan muchos registros); por defecto 20 intentos cada 15 minutos.
  authRateLimit?: { windowMs: number; limit: number } | false;
  // Ruta absoluta al build del cliente; si se indica, Express lo sirve
  // (producción: un solo proceso para API y frontend, mismo origen).
  clientDist?: string | undefined;
  // Clave compartida con el bot de WhatsApp. Si no se indica, /api/service no
  // se monta: sin bot desplegado no hay razón para exponer esa superficie, y
  // una clave vacía por descuido no debe dejarla abierta.
  serviceApiKey?: string | undefined;
}

// La app recibe sus dependencias en lugar de crearlas (inyección de
// dependencias): los tests le pasan un pool contra un esquema aislado y un
// secreto propio, y queda separada del listen() para usarla con supertest
// sin abrir puertos.
export function createApp({
  db,
  jwtSecret,
  authRateLimit,
  clientDist,
  serviceApiKey,
}: AppDependencies): express.Express {
  const app = express();

  // Headers de seguridad estándar (CSP, X-Content-Type-Options, etc.).
  app.use(helmet());
  app.use(express.json());

  // Nota para despliegue detrás de un proxy (nginx, Render, Railway):
  // activar app.set('trust proxy', 1) para que el rate limit vea la IP real.
  const authLimiter =
    authRateLimit === false
      ? undefined
      : rateLimit({
          windowMs: authRateLimit?.windowMs ?? 15 * 60 * 1000,
          limit: authRateLimit?.limit ?? 20,
          standardHeaders: true,
          legacyHeaders: false,
          message: { error: 'Demasiados intentos. Probá de nuevo en unos minutos.' },
        });

  const userRepository = new UserRepository(db);
  const groupRepository = new GroupRepository(db);
  const expenseRepository = new ExpenseRepository(db);
  const settlementRepository = new SettlementRepository(db);
  const invitationRepository = new InvitationRepository(db);
  const authService = new AuthService(userRepository, jwtSecret);
  const groupService = new GroupService(groupRepository, userRepository);
  const expenseService = new ExpenseService(expenseRepository, groupRepository);
  const invitationService = new InvitationService(invitationRepository, groupRepository);
  const accountLinkService = new AccountLinkService(userRepository, invitationService);
  const balanceService = new BalanceService(
    groupRepository,
    expenseRepository,
    settlementRepository,
    userRepository,
  );

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', createAuthRouter(authService, authLimiter));
  app.use(
    '/api/groups',
    createGroupRouter({
      auth: authService,
      groups: groupRepository,
      groupService,
      expenseService,
      balanceService,
      invitationService,
    }),
  );

  if (serviceApiKey) {
    app.use('/api/service', createServiceRouter({ serviceApiKey, accountLinkService, auth: authService }));
  }

  // 404 JSON solo para rutas de API desconocidas.
  app.use('/api', (_req, _res, next) => {
    next(ApiError.notFound('Ruta no encontrada'));
  });

  if (clientDist) {
    app.use(express.static(clientDist));
    // Fallback de SPA: cualquier GET que no sea de la API ni un archivo
    // estático devuelve index.html y React Router resuelve la ruta.
    app.use((req, res, next) => {
      if (req.method !== 'GET') {
        next();
        return;
      }
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}
