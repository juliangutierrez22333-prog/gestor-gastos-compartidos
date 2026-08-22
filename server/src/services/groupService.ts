import { ApiError } from '../errors.js';
import type { GroupMemberRow, GroupRepository, GroupRow } from '../repositories/groupRepository.js';
import type { UserRepository } from '../repositories/userRepository.js';

// Hacia afuera la API habla camelCase; snake_case es un detalle de la BD
// que no debe filtrarse a los clientes.
export interface GroupSummary {
  id: number;
  name: string;
  createdBy: number;
  createdAt: string;
}

export interface GroupMember {
  id: number;
  name: string;
  // Nulo para quienes se sumaron desde WhatsApp. El teléfono no se expone
  // acá a propósito: sería filtrarle el número de cada uno al resto del grupo.
  email: string | null;
  joinedAt: string;
}

function toSummary(row: GroupRow): GroupSummary {
  return { id: row.id, name: row.name, createdBy: row.created_by, createdAt: row.created_at };
}

function toMember(row: GroupMemberRow): GroupMember {
  return { id: row.user_id, name: row.name, email: row.email, joinedAt: row.joined_at };
}

export class GroupService {
  constructor(
    private readonly groups: GroupRepository,
    private readonly users: UserRepository,
  ) {}

  async createGroup(name: string, creatorId: number): Promise<GroupSummary> {
    return toSummary(await this.groups.create(name, creatorId));
  }

  async listGroups(userId: number): Promise<GroupSummary[]> {
    return (await this.groups.listByUser(userId)).map(toSummary);
  }

  async getGroupDetail(groupId: number): Promise<{ group: GroupSummary; members: GroupMember[] }> {
    // Las dos consultas son independientes: en paralelo cuestan una sola ida
    // y vuelta a la base en lugar de dos encadenadas.
    const [group, members] = await Promise.all([
      this.groups.findById(groupId),
      this.groups.listMembers(groupId),
    ]);
    if (!group) {
      throw ApiError.notFound('Grupo no encontrado');
    }
    return { group: toSummary(group), members: members.map(toMember) };
  }

  async addMemberByEmail(groupId: number, email: string): Promise<GroupMember[]> {
    const user = await this.users.findByEmail(email);
    if (!user) {
      throw ApiError.notFound('No existe un usuario registrado con ese email');
    }
    if (await this.groups.isMember(groupId, user.id)) {
      throw ApiError.conflict('Ese usuario ya es miembro del grupo');
    }
    await this.groups.addMember(groupId, user.id);
    return (await this.groups.listMembers(groupId)).map(toMember);
  }

  // Reglas: cualquier miembro puede salir por su cuenta; solo el creador
  // puede eliminar a otros; el creador no puede salir (dejaría el grupo
  // sin responsable — limitación deliberada del alcance actual).
  async removeMember(groupId: number, targetUserId: number, requesterId: number): Promise<void> {
    const [group, isMember] = await Promise.all([
      this.groups.findById(groupId),
      this.groups.isMember(groupId, targetUserId),
    ]);
    if (!group) {
      throw ApiError.notFound('Grupo no encontrado');
    }
    if (!isMember) {
      throw ApiError.notFound('Ese usuario no es miembro del grupo');
    }
    // Primero permisos del solicitante (403), después reglas sobre el
    // objetivo (400): sin permiso, la respuesta no debe variar según quién
    // sea el objetivo.
    if (requesterId !== targetUserId && requesterId !== group.created_by) {
      throw ApiError.forbidden('Solo el creador puede eliminar a otros miembros');
    }
    if (targetUserId === group.created_by) {
      throw ApiError.badRequest('El creador no puede salir de su propio grupo');
    }
    await this.groups.removeMember(groupId, targetUserId);
  }
}
