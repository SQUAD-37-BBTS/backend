import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { UsuarioAutenticado } from '../auth/decorators.js';
import type { TransactionClient } from '../prisma/prisma.service.js';

type TipoPapel = 'Owner' | 'Steward' | 'Responsavel_Tecnico' | 'Consumidor';

/**
 * Ativo descontinuado é só leitura: papéis, questionário, cadastro e trilha
 * ficam como estavam quando ele saiu de uso.
 */
export function exigirAtivoEmUso(ativo: { situacao: string }) {
  if (ativo.situacao === 'Descontinuado') {
    throw new ConflictException('Ativo descontinuado não pode ser alterado');
  }
}

/**
 * Exige que o usuário exerça um dos papéis informados no ativo.
 * Admin do sistema passa sempre. Ativo inexistente vira 404 (P2025).
 * Devolve a situação do ativo, para quem precisar restringir por ela.
 */
export async function exigirPapelNoAtivo(
  tx: Pick<TransactionClient, 'ativo' | 'papel_ativo'>,
  ativoId: string,
  usuario: UsuarioAutenticado,
  permitidos: TipoPapel[],
) {
  const ativo = await tx.ativo.findUniqueOrThrow({
    where: { id: ativoId },
    select: { situacao: true },
  });
  if (usuario.papel === 'Admin') return ativo;

  const exerce = await tx.papel_ativo.count({
    where: {
      ativo_id: ativoId,
      pessoa_id: usuario.id,
      tipo_papel: { in: permitidos },
    },
  });
  if (!exerce) {
    throw new ForbiddenException(
      `Requer o papel ${permitidos.join(' ou ')} neste ativo`,
    );
  }
  return ativo;
}
