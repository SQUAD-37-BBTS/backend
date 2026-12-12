import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

/** Perguntas Sim/Não do questionário de avaliação (mesma lista do front). */
export const PERGUNTAS_QUESTIONARIO = [
  'usa_ia',
  'usa_modelo_fundacional',
  'usa_dados_pessoais',
  'interage_com_cliente_final',
  'decisao_automatizada',
  'supervisao_humana',
] as const;

type Respostas = Record<string, unknown>;

/**
 * Chaves ainda sem resposta. O modelo fundacional só é exigido de quem declara
 * usar um; aceita o formato atual (objeto do catálogo) e o antigo (texto).
 */
export function respostasPendentes(respostas: Respostas | null | undefined) {
  const r = respostas ?? {};
  const faltam: string[] = PERGUNTAS_QUESTIONARIO.filter(
    (chave) => typeof r[chave] !== 'boolean',
  );
  if (r.usa_modelo_fundacional === true && (r.modelo_fundacional ?? null) === null) {
    faltam.push('modelo_fundacional');
  }
  return faltam;
}

/** Rascunho parcial é aceito, mas cada resposta Sim/Não precisa ser booleana. */
export function validarRespostas(respostas: Respostas) {
  const invalida = PERGUNTAS_QUESTIONARIO.find(
    (chave) =>
      (respostas[chave] ?? null) !== null &&
      typeof respostas[chave] !== 'boolean',
  );
  if (invalida) {
    throw new BadRequestException(`${invalida} deve ser true ou false`);
  }
}

const ausente = (chave: string) => ({
  respostas: { path: [chave], equals: Prisma.AnyNull },
});

/**
 * Equivalente em SQL a `respostasPendentes(...).length > 0`.
 * Escrito na forma positiva de propósito: negar "está completo" descartaria
 * os ativos com chave ausente, porque em SQL `NOT NULL` continua sendo NULL.
 */
export const QUESTIONARIO_PENDENTE: Prisma.ativoWhereInput = {
  OR: [
    { contextualizacao_avaliacao: { is: null } },
    {
      contextualizacao_avaliacao: {
        is: {
          OR: [
            ...PERGUNTAS_QUESTIONARIO.map(ausente),
            {
              AND: [
                {
                  respostas: { path: ['usa_modelo_fundacional'], equals: true },
                },
                ausente('modelo_fundacional'),
              ],
            },
          ],
        },
      },
    },
  ],
};
