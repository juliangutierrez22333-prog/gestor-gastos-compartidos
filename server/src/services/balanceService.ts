import { ApiError } from '../errors.js';
import type { ExpenseRepository } from '../repositories/expenseRepository.js';
import type { GroupRepository } from '../repositories/groupRepository.js';
import type { SettlementRepository, SettlementRow } from '../repositories/settlementRepository.js';
import type { UserRepository } from '../repositories/userRepository.js';
import { computeNetBalances, suggestSettlements, type Transfer } from './balance.js';

export interface MemberBalance {
  userId: number;
  name: string;
  netCents: number;
}

export interface Settlement {
  id: number;
  fromUser: number;
  toUser: number;
  amountCents: number;
  createdAt: string;
}

export interface GroupBalances {
  balances: MemberBalance[];
  suggestedSettlements: Transfer[];
}

function toSettlement(row: SettlementRow): Settlement {
  return {
    id: row.id,
    fromUser: row.from_user,
    toUser: row.to_user,
    amountCents: row.amount_cents,
    createdAt: row.created_at,
  };
}

export class BalanceService {
  constructor(
    private readonly groups: GroupRepository,
    private readonly expenses: ExpenseRepository,
    private readonly settlements: SettlementRepository,
    private readonly users: UserRepository,
  ) {}

  // Los balances se calculan siempre desde los datos crudos (gastos, splits
  // y pagos): única fuente de verdad, nada que pueda quedar desincronizado.
  async getGroupBalances(groupId: number): Promise<GroupBalances> {
    // Las cuatro consultas son independientes entre sí: en paralelo cuestan
    // una ida y vuelta a la base en vez de cuatro encadenadas.
    const [members, expenseRows, splitRows, settlementRows] = await Promise.all([
      this.groups.listMembers(groupId),
      this.expenses.listByGroup(groupId),
      this.expenses.listSplitsByGroup(groupId),
      this.settlements.listByGroup(groupId),
    ]);

    const net = computeNetBalances({
      memberIds: members.map((m) => m.user_id),
      payments: expenseRows.map((e) => ({ userId: e.paid_by, amountCents: e.amount_cents })),
      shares: splitRows.map((s) => ({ userId: s.user_id, amountCents: s.amount_cents })),
      settlements: settlementRows.map((s) => ({
        fromUser: s.from_user,
        toUser: s.to_user,
        amountCents: s.amount_cents,
      })),
    });

    // Un ex-miembro con movimientos históricos sigue apareciendo en los
    // balances: su nombre se busca aparte porque ya no está en group_members.
    // Van todos en una sola consulta — uno por usuario sería un N+1.
    const nameById = new Map(members.map((m) => [m.user_id, m.name]));
    const missingIds = net.filter((b) => !nameById.has(b.userId)).map((b) => b.userId);
    for (const user of await this.users.findByIds(missingIds)) {
      nameById.set(user.id, user.name);
    }

    const balances = net.map((b) => ({
      userId: b.userId,
      name: nameById.get(b.userId) ?? 'Usuario desconocido',
      netCents: b.netCents,
    }));

    return { balances, suggestedSettlements: suggestSettlements(net) };
  }

  // fromUser es siempre quien hace la petición: solo registrás pagos que
  // hiciste vos, nadie puede inventar pagos en nombre de otro.
  async createSettlement(
    groupId: number,
    fromUser: number,
    input: { toUser: number; amountCents: number },
  ): Promise<Settlement> {
    if (input.toUser === fromUser) {
      throw ApiError.badRequest('No podés registrar un pago a vos mismo');
    }
    if (!(await this.groups.isMember(groupId, input.toUser))) {
      throw ApiError.badRequest('El destinatario debe ser miembro del grupo');
    }
    return toSettlement(
      await this.settlements.create(groupId, fromUser, input.toUser, input.amountCents),
    );
  }

  async listSettlements(groupId: number): Promise<Settlement[]> {
    return (await this.settlements.listByGroup(groupId)).map(toSettlement);
  }
}
