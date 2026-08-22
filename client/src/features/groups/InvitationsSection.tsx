import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../../api/client';
import * as groupsApi from '../../api/groups';
import type { Invitation } from '../../types/api';

function formatearVencimiento(iso: string): string {
  const dias = Math.ceil((new Date(iso).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  if (dias <= 0) return 'vence hoy';
  return dias === 1 ? 'vence mañana' : `vence en ${dias} días`;
}

// Códigos para sumarse al grupo desde WhatsApp. Cualquier miembro puede
// generarlos: el caso de uso es compartirlos en el chat del grupo.
export function InvitationsSection({ groupId }: { groupId: number }) {
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [error, setError] = useState('');
  const [copiado, setCopiado] = useState('');
  const [generando, setGenerando] = useState(false);

  const reload = useCallback(() => {
    return groupsApi
      .listInvitations(groupId)
      .then((data) => {
        setInvitations(data.invitations);
        setError('');
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [groupId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function handleGenerar() {
    setError('');
    setGenerando(true);
    try {
      await groupsApi.createInvitation(groupId);
      await reload();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setGenerando(false);
    }
  }

  // El portapapeles puede fallar (permisos, contexto no seguro); si pasa, el
  // código sigue visible en pantalla para copiarlo a mano.
  function handleCopiar(code: string) {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopiado(code);
        setTimeout(() => setCopiado(''), 2000);
      })
      .catch(() => setError('No se pudo copiar. Seleccioná el código a mano.'));
  }

  return (
    <section>
      <h2>Códigos de invitación</h2>
      <p className="hint">
        Para sumarse desde WhatsApp: el bot pide uno de estos códigos después de preguntar el
        nombre. Vencen a los 7 días y sirven para varias personas.
      </p>

      {invitations.length === 0 ? (
        <p>No hay códigos activos.</p>
      ) : (
        <ul className="member-list">
          {invitations.map((inv) => (
            <li key={inv.code}>
              <span>
                <code>{inv.code}</code>{' '}
                <em className="tag">{formatearVencimiento(inv.expiresAt)}</em>
              </span>
              <button type="button" onClick={() => handleCopiar(inv.code)}>
                {copiado === inv.code ? 'Copiado' : 'Copiar'}
              </button>
            </li>
          ))}
        </ul>
      )}

      <button type="button" onClick={() => void handleGenerar()} disabled={generando}>
        {generando ? 'Generando...' : 'Generar código'}
      </button>

      {error && <p className="error-message">{error}</p>}
    </section>
  );
}
