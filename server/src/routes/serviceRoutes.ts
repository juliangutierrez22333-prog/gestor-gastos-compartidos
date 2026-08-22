import { Router } from 'express';

import {
  createServiceController,
  issueTokenSchema,
  linkSchema,
} from '../controllers/serviceController.js';
import { requireServiceKey } from '../middleware/serviceAuth.js';
import { validateBody } from '../middleware/validate.js';
import type { AccountLinkService } from '../services/accountLinkService.js';
import type { AuthService } from '../services/authService.js';

export interface ServiceRouterDeps {
  serviceApiKey: string;
  accountLinkService: AccountLinkService;
  auth: AuthService;
}

// API para el bot de WhatsApp, que corre en su propio repo y su propio deploy.
// Deliberadamente mínima: solo lo que el bot no puede resolver por su cuenta.
// El registro de gastos NO vive acá — el bot usa POST /api/groups/:id/expenses
// con el token que le da /tokens, o sea el mismo endpoint que usa la web.
export function createServiceRouter(deps: ServiceRouterDeps): Router {
  const router = Router();
  const controller = createServiceController(deps.accountLinkService, deps.auth);

  router.use(requireServiceKey(deps.serviceApiKey));

  router.post('/link', validateBody(linkSchema), controller.link);
  router.post('/tokens', validateBody(issueTokenSchema), controller.issueToken);

  return router;
}
