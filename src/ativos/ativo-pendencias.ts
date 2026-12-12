import type { Prisma } from '../generated/prisma/client.js';
import { QUESTIONARIO_PENDENTE, respostasPendentes } from './questionario.js';

/**
 * Definição única de pendência, usada na listagem, no detalhe e no dashboard,
 * para que os números de um indicador batam com a lista que ele abre.
 * Ativo descontinuado não gera pendência.
 */
const EM_USO = {
  situacao: { not: 'Descontinuado' },
} satisfies Prisma.ativoWhereInput;

/** Owner que ainda pode agir: pessoa desativada não conta. */
export const OWNER_ATIVO = {
  tipo_papel: 'Owner',
  pessoa: { ativo: true },
} satisfies Prisma.papel_ativoWhereInput;

export const SEM_OWNER: Prisma.ativoWhereInput = {
  ...EM_USO,
  papel_ativo: { none: OWNER_ATIVO },
};

export const SEM_QUESTIONARIO: Prisma.ativoWhereInput = {
  AND: [EM_USO, QUESTIONARIO_PENDENTE],
};

export interface PapelComPessoa {
  tipo_papel: string;
  pessoa: { ativo: boolean };
}

export const temOwnerAtivo = (papeis: PapelComPessoa[]) =>
  papeis.some((p) => p.tipo_papel === 'Owner' && p.pessoa.ativo);

export function pendenciasDe(ativo: {
  situacao: string;
  papel_ativo: PapelComPessoa[];
  contextualizacao_avaliacao: { respostas: unknown } | null;
}) {
  if (ativo.situacao === 'Descontinuado') return [];
  const respostas = ativo.contextualizacao_avaliacao?.respostas;
  return [
    ...(temOwnerAtivo(ativo.papel_ativo) ? [] : ['sem_owner']),
    ...(respostasPendentes(respostas as Record<string, unknown>).length
      ? ['sem_questionario']
      : []),
  ];
}
