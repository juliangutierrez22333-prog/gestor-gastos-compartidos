import type { Pool } from 'pg';

export interface ExpenseRow {
  id: number;
  group_id: number;
  paid_by: number;
  description: string;
  amount_cents: number;
  expense_date: string;
  created_at: string;
}

export interface ExpenseSplitRow {
  expense_id: number;
  user_id: number;
  amount_cents: number;
}

export interface CreateExpenseData {
  groupId: number;
  paidBy: number;
  description: string;
  amountCents: number;
  expenseDate: string;
  splits: { userId: number; amountCents: number }[];
}

export class ExpenseRepository {
  constructor(private readonly db: Pool) {}

  // Gasto y divisiones se insertan en una transacción: un gasto sin sus
  // splits rompería la invariante suma(splits) = monto. Como en groups, la
  // transacción necesita un cliente dedicado para que BEGIN, los INSERT y el
  // COMMIT viajen todos por la misma conexión.
  async create(data: CreateExpenseData): Promise<ExpenseRow> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<ExpenseRow>(
        `INSERT INTO expenses (group_id, paid_by, description, amount_cents, expense_date)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [data.groupId, data.paidBy, data.description, data.amountCents, data.expenseDate],
      );
      const expense = rows[0];
      if (!expense) {
        throw new Error('No se pudo leer el gasto recién creado');
      }

      // Todos los splits en una sola sentencia. Con SQLite un INSERT por
      // participante no costaba nada; contra una base gestionada cada
      // consulta es una ida y vuelta por red, y un gasto compartido tiene
      // tantos splits como miembros del grupo.
      await client.query(
        `INSERT INTO expense_splits (expense_id, user_id, amount_cents)
         SELECT $1::integer, * FROM unnest($2::integer[], $3::integer[])`,
        [
          expense.id,
          data.splits.map((split) => split.userId),
          data.splits.map((split) => split.amountCents),
        ],
      );
      await client.query('COMMIT');
      return expense;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findById(id: number): Promise<ExpenseRow | undefined> {
    const { rows } = await this.db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = $1', [id]);
    return rows[0];
  }

  async listByGroup(groupId: number): Promise<ExpenseRow[]> {
    const { rows } = await this.db.query<ExpenseRow>(
      `SELECT * FROM expenses
       WHERE group_id = $1
       ORDER BY expense_date DESC, id DESC`,
      [groupId],
    );
    return rows;
  }

  // Todos los splits del grupo en una sola consulta: evita el clásico N+1
  // de pedir los splits gasto por gasto al armar el listado.
  async listSplitsByGroup(groupId: number): Promise<ExpenseSplitRow[]> {
    const { rows } = await this.db.query<ExpenseSplitRow>(
      `SELECT es.*
       FROM expense_splits es
       JOIN expenses e ON e.id = es.expense_id
       WHERE e.group_id = $1`,
      [groupId],
    );
    return rows;
  }

  async listSplitsByExpense(expenseId: number): Promise<ExpenseSplitRow[]> {
    const { rows } = await this.db.query<ExpenseSplitRow>(
      'SELECT * FROM expense_splits WHERE expense_id = $1',
      [expenseId],
    );
    return rows;
  }

  async delete(id: number): Promise<void> {
    // ON DELETE CASCADE elimina los splits asociados.
    await this.db.query('DELETE FROM expenses WHERE id = $1', [id]);
  }
}
