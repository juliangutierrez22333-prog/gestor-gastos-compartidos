import type { Pool } from 'pg';

export interface SettlementRow {
  id: number;
  group_id: number;
  from_user: number;
  to_user: number;
  amount_cents: number;
  created_at: string;
}

export class SettlementRepository {
  constructor(private readonly db: Pool) {}

  async create(
    groupId: number,
    fromUser: number,
    toUser: number,
    amountCents: number,
  ): Promise<SettlementRow> {
    const { rows } = await this.db.query<SettlementRow>(
      `INSERT INTO settlements (group_id, from_user, to_user, amount_cents)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [groupId, fromUser, toUser, amountCents],
    );
    const settlement = rows[0];
    if (!settlement) {
      throw new Error('No se pudo leer el pago recién creado');
    }
    return settlement;
  }

  async findById(id: number): Promise<SettlementRow | undefined> {
    const { rows } = await this.db.query<SettlementRow>(
      'SELECT * FROM settlements WHERE id = $1',
      [id],
    );
    return rows[0];
  }

  async listByGroup(groupId: number): Promise<SettlementRow[]> {
    const { rows } = await this.db.query<SettlementRow>(
      'SELECT * FROM settlements WHERE group_id = $1 ORDER BY created_at DESC, id DESC',
      [groupId],
    );
    return rows;
  }
}
