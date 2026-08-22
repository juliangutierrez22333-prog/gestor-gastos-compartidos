// Tipos de las respuestas de la API. Espejo de los DTOs del servidor:
// si el backend cambia una forma, estos tipos se actualizan a la par.

// Las cuentas creadas desde el bot de WhatsApp se identifican por teléfono y
// no tienen email; las creadas por la web son al revés. Nunca faltan ambos.
export interface PublicUser {
  id: number;
  email: string | null;
  phone: string | null;
  name: string;
}

export interface AuthResult {
  user: PublicUser;
  token: string;
}

export interface GroupSummary {
  id: number;
  name: string;
  createdBy: number;
  createdAt: string;
}

export interface GroupMember {
  id: number;
  name: string;
  // Nulo para quienes se sumaron desde WhatsApp. El servidor no expone el
  // teléfono acá: sería filtrarle el número de cada uno al resto del grupo.
  email: string | null;
  joinedAt: string;
}

export interface GroupDetail {
  group: GroupSummary;
  members: GroupMember[];
}

export interface ExpenseSplit {
  userId: number;
  amountCents: number;
}

export interface Expense {
  id: number;
  description: string;
  amountCents: number;
  paidBy: number;
  expenseDate: string;
  createdAt: string;
  splits: ExpenseSplit[];
}

export interface MemberBalance {
  userId: number;
  name: string;
  netCents: number;
}

export interface SuggestedSettlement {
  fromUser: number;
  toUser: number;
  amountCents: number;
}

export interface GroupBalances {
  balances: MemberBalance[];
  suggestedSettlements: SuggestedSettlement[];
}

export interface Settlement {
  id: number;
  fromUser: number;
  toUser: number;
  amountCents: number;
  createdAt: string;
}

// Código para sumarse a un grupo desde WhatsApp. Lo genera cualquier miembro
// desde la web y se le pasa al bot cuando lo pide.
export interface Invitation {
  code: string;
  groupId: number;
  expiresAt: string;
}
