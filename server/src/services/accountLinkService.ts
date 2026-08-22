import { UniqueViolationError } from '../repositories/errors.js';
import type { UserRepository, UserRow } from '../repositories/userRepository.js';
import type { InvitationService } from './invitationService.js';

export interface LinkResult {
  userId: number;
  groupId: number;
  name: string;
}

// Vincula un teléfono con un grupo canjeando un código de invitación. Es lo
// que el bot necesita para que alguien que solo existe en WhatsApp pueda
// cargar gastos: crea la cuenta si hace falta y la suma al grupo.
//
// Este servicio no sabe nada de WhatsApp ni de Twilio. Recibe un teléfono ya
// normalizado y confía en que quien llama verificó que la persona lo controla.
export class AccountLinkService {
  constructor(
    private readonly users: UserRepository,
    private readonly invitations: InvitationService,
  ) {}

  async linkByCode(input: { phone: string; name: string; code: string }): Promise<LinkResult> {
    // El código se valida primero, antes de crear nada: si es inválido, este
    // throw evita dejar una cuenta huérfana que no pertenece a ningún grupo.
    const groupId = await this.invitations.resolveGroupByCode(input.code);

    const usuario = await this.findOrCreateByPhone(input.phone, input.name);
    await this.invitations.join(groupId, usuario.id);

    return { userId: usuario.id, groupId, name: usuario.name };
  }

  // Si el número ya tiene cuenta se reutiliza tal cual, sin pisarle el nombre:
  // alguien que se suma a un segundo grupo sigue siendo la misma persona, y el
  // nombre que eligió la primera vez es el que ya aparece en los balances.
  private async findOrCreateByPhone(phone: string, name: string): Promise<UserRow> {
    const existente = await this.users.findByPhone(phone);
    if (existente) {
      return existente;
    }

    try {
      return await this.users.createWithPhone(phone, name);
    } catch (error) {
      // Dos mensajes del mismo número llegaron a la vez y el otro ganó la
      // carrera: la cuenta que buscábamos crear ya existe.
      if (error instanceof UniqueViolationError) {
        const creadoPorElOtro = await this.users.findByPhone(phone);
        if (creadoPorElOtro) {
          return creadoPorElOtro;
        }
      }
      throw error;
    }
  }
}
