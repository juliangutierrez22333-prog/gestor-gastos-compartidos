import { Router } from 'express';

import {
  createBalanceController,
  createSettlementSchema,
} from '../controllers/balanceController.js';
import {
  addMemberSchema,
  createGroupController,
  createGroupSchema,
} from '../controllers/groupController.js';
import { createInvitationController } from '../controllers/invitationController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireGroupMember } from '../middleware/groupAccess.js';
import { validateBody } from '../middleware/validate.js';
import type { GroupRepository } from '../repositories/groupRepository.js';
import type { AuthService } from '../services/authService.js';
import type { BalanceService } from '../services/balanceService.js';
import type { ExpenseService } from '../services/expenseService.js';
import type { GroupService } from '../services/groupService.js';
import type { InvitationService } from '../services/invitationService.js';
import { createExpenseRouter } from './expenseRoutes.js';

export interface GroupRouterDeps {
  auth: AuthService;
  groups: GroupRepository;
  groupService: GroupService;
  expenseService: ExpenseService;
  balanceService: BalanceService;
  invitationService: InvitationService;
}

export function createGroupRouter(deps: GroupRouterDeps): Router {
  const router = Router();
  const controller = createGroupController(deps.groupService);
  const balances = createBalanceController(deps.balanceService);
  const invitations = createInvitationController(deps.invitationService);
  const memberOnly = requireGroupMember(deps.groups);

  // Todas las rutas de grupos requieren usuario autenticado.
  router.use(requireAuth(deps.auth));

  router.post('/', validateBody(createGroupSchema), controller.create);
  router.get('/', controller.list);

  // Las rutas sobre un grupo puntual exigen además ser miembro.
  router.get('/:id', memberOnly, controller.detail);
  router.post('/:id/members', memberOnly, validateBody(addMemberSchema), controller.addMember);
  router.delete('/:id/members/:userId', memberOnly, controller.removeMember);

  router.get('/:id/balances', memberOnly, balances.getBalances);
  router.post(
    '/:id/settlements',
    memberOnly,
    validateBody(createSettlementSchema),
    balances.createSettlement,
  );
  router.get('/:id/settlements', memberOnly, balances.listSettlements);

  // Cualquier miembro puede generar un código: el caso de uso es compartirlo
  // en el chat del grupo, y restringirlo al creador solo agregaría fricción.
  router.post('/:id/invitations', memberOnly, invitations.create);
  router.get('/:id/invitations', memberOnly, invitations.list);

  // Los gastos viven dentro de un grupo: heredan el chequeo de membresía.
  router.use('/:id/expenses', memberOnly, createExpenseRouter(deps.expenseService));

  return router;
}
