import type { RequestHandler } from 'express';

import { authenticatedUserId } from '../middleware/auth.js';
import { groupIdOf } from '../middleware/groupAccess.js';
import type { InvitationService } from '../services/invitationService.js';

interface InvitationController {
  create: RequestHandler;
  list: RequestHandler;
}

export function createInvitationController(service: InvitationService): InvitationController {
  return {
    create: async (req, res) => {
      const invitation = await service.createForGroup(groupIdOf(req), authenticatedUserId(req));
      res.status(201).json({ invitation });
    },

    list: async (req, res) => {
      res.json({ invitations: await service.listForGroup(groupIdOf(req)) });
    },
  };
}
