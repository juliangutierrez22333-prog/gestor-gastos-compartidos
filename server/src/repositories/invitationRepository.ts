import type { Pool } from 'pg';

import { isUniqueViolation, UniqueViolationError } from './errors.js';

export interface InvitationRow {
  id: number;
  group_id: number;
  code: string;
  created_by: number;
  expires_at: string;
  created_at: string;
}

export class InvitationRepository {
  constructor(private readonly db: Pool) {}

  async create(
    groupId: number,
    code: string,
    createdBy: number,
    expiresAt: string,
  ): Promise<InvitationRow> {
    let rows: InvitationRow[];
    try {
      ({ rows } = await this.db.query<InvitationRow>(
        `INSERT INTO invitations (group_id, code, created_by, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [groupId, code, createdBy, expiresAt],
      ));
    } catch (error) {
      // Colisión de código generado al azar. El servicio reintenta con otro.
      if (isUniqueViolation(error)) {
        throw new UniqueViolationError(error.constraint, { cause: error });
      }
      throw error;
    }

    const invitation = rows[0];
    if (!invitation) {
      throw new Error('No se pudo leer la invitación recién creada');
    }
    return invitation;
  }

  // Solo devuelve códigos vigentes: el vencimiento se evalúa en la base, con
  // su reloj, y no con el del proceso de Node.
  async findVigenteByCode(code: string): Promise<InvitationRow | undefined> {
    const { rows } = await this.db.query<InvitationRow>(
      'SELECT * FROM invitations WHERE code = $1 AND expires_at > now()',
      [code],
    );
    return rows[0];
  }

  async listVigentesByGroup(groupId: number): Promise<InvitationRow[]> {
    const { rows } = await this.db.query<InvitationRow>(
      `SELECT * FROM invitations
       WHERE group_id = $1 AND expires_at > now()
       ORDER BY created_at DESC, id DESC`,
      [groupId],
    );
    return rows;
  }
}
