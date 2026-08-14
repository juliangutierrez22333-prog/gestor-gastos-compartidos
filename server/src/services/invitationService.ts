import { randomInt } from 'node:crypto';

import { ApiError } from '../errors.js';
import { UniqueViolationError } from '../repositories/errors.js';
import type { GroupRepository } from '../repositories/groupRepository.js';
import type {
  InvitationRepository,
  InvitationRow,
} from '../repositories/invitationRepository.js';

// Sin I, L, O, 0 ni 1: el código se dicta por voz o se copia a mano desde un
// chat, y esos caracteres se confunden entre sí. Quedan 32 símbolos, o sea
// 5 bits por carácter y 40 bits en total para un código de 8.
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LARGO_CODIGO = 8;
const VIGENCIA_DIAS = 7;
const INTENTOS_MAX = 5;

export interface Invitation {
  code: string;
  groupId: number;
  expiresAt: string;
}

function toInvitation(row: InvitationRow): Invitation {
  return { code: row.code, groupId: row.group_id, expiresAt: row.expires_at };
}

function generarCodigo(): string {
  const letras: string[] = [];
  for (let i = 0; i < LARGO_CODIGO; i += 1) {
    // randomInt del módulo crypto: uniforme y criptográficamente seguro.
    // Math.random() sería adivinable y acá el código es una credencial.
    letras.push(ALFABETO.charAt(randomInt(ALFABETO.length)));
  }
  return letras.join('');
}

export class InvitationService {
  constructor(
    private readonly invitations: InvitationRepository,
    private readonly groups: GroupRepository,
  ) {}

  async createForGroup(groupId: number, creatorId: number): Promise<Invitation> {
    const expiresAt = new Date(Date.now() + VIGENCIA_DIAS * 24 * 60 * 60 * 1000).toISOString();

    // Con 40 bits la colisión es improbable, pero quien decide es el índice
    // único de la base: si choca, se reintenta con otro código.
    for (let intento = 1; intento <= INTENTOS_MAX; intento += 1) {
      try {
        return toInvitation(
          await this.invitations.create(groupId, generarCodigo(), creatorId, expiresAt),
        );
      } catch (error) {
        if (error instanceof UniqueViolationError && intento < INTENTOS_MAX) {
          continue;
        }
        throw error;
      }
    }
    // Inalcanzable: el bucle solo sale por return o por throw.
    throw new Error('No se pudo generar un código de invitación único');
  }

  async listForGroup(groupId: number): Promise<Invitation[]> {
    return (await this.invitations.listVigentesByGroup(groupId)).map(toInvitation);
  }

  // Valida un código vigente y devuelve a qué grupo da acceso, sin sumar a
  // nadie. Va separado de la incorporación para que quien canjea pueda
  // rechazar un código inválido antes de crear cuentas que quedarían sueltas.
  async resolveGroupByCode(code: string): Promise<number> {
    const invitation = await this.invitations.findVigenteByCode(code);
    if (!invitation) {
      // Mismo mensaje para inexistente y vencido: distinguirlos permitiría
      // sondear qué códigos existen probando de a uno.
      throw ApiError.notFound('El código no existe o ya venció');
    }
    return invitation.group_id;
  }

  // Incorpora a alguien al grupo. Es idempotente: reenviar un código ya
  // canjeado no es un error, que es el caso normal en un chat de WhatsApp.
  async join(groupId: number, userId: number): Promise<void> {
    await this.groups.addMember(groupId, userId);
  }
}
