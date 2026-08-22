import type { Pool } from 'pg';

export interface GroupRow {
  id: number;
  name: string;
  created_by: number;
  created_at: string;
}

export interface GroupMemberRow {
  user_id: number;
  name: string;
  // Nulo si la persona se sumó desde WhatsApp y no tiene cuenta web.
  email: string | null;
  joined_at: string;
}

export class GroupRepository {
  constructor(private readonly db: Pool) {}

  // Crear el grupo y sumar al creador como miembro es una sola operación
  // atómica: no puede existir un grupo sin su creador dentro.
  //
  // La transacción exige un cliente dedicado del pool. Emitir BEGIN sobre el
  // pool no sirve: cada query puede salir por una conexión distinta, así que
  // el INSERT quedaría fuera de la transacción abierta y el ROLLBACK no lo
  // desharía. Es la diferencia de fondo con la conexión única de SQLite.
  async create(name: string, createdBy: number): Promise<GroupRow> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<GroupRow>(
        'INSERT INTO groups (name, created_by) VALUES ($1, $2) RETURNING *',
        [name, createdBy],
      );
      const group = rows[0];
      if (!group) {
        throw new Error('No se pudo leer el grupo recién creado');
      }
      await client.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [
        group.id,
        createdBy,
      ]);
      await client.query('COMMIT');
      return group;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findById(id: number): Promise<GroupRow | undefined> {
    const { rows } = await this.db.query<GroupRow>('SELECT * FROM groups WHERE id = $1', [id]);
    return rows[0];
  }

  async listByUser(userId: number): Promise<GroupRow[]> {
    const { rows } = await this.db.query<GroupRow>(
      `SELECT g.*
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = $1
       ORDER BY g.created_at DESC, g.id DESC`,
      [userId],
    );
    return rows;
  }

  async isMember(groupId: number, userId: number): Promise<boolean> {
    const { rows } = await this.db.query(
      'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, userId],
    );
    return rows.length > 0;
  }

  async listMembers(groupId: number): Promise<GroupMemberRow[]> {
    const { rows } = await this.db.query<GroupMemberRow>(
      `SELECT u.id AS user_id, u.name, u.email, gm.joined_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1
       ORDER BY gm.joined_at, u.id`,
      [groupId],
    );
    return rows;
  }

  // Idempotente: sumar a alguien que ya es miembro no hace nada en vez de
  // reventar contra la clave primaria compuesta. Lo necesita el canje de
  // códigos de invitación, donde reenviar el código es un caso esperable.
  // El 409 de "ya es miembro" que devuelve la web sigue saliendo del chequeo
  // explícito en GroupService, antes de llegar acá.
  async addMember(groupId: number, userId: number): Promise<void> {
    await this.db.query(
      `INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)
       ON CONFLICT (group_id, user_id) DO NOTHING`,
      [groupId, userId],
    );
  }

  async removeMember(groupId: number, userId: number): Promise<void> {
    await this.db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [
      groupId,
      userId,
    ]);
  }
}
