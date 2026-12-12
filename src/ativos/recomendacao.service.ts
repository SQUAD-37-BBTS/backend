import { ConflictException, Injectable } from '@nestjs/common';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { UsuarioAutenticado } from '../auth/decorators.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { temOwnerAtivo, type PapelComPessoa } from './ativo-pendencias.js';
import { exigirPapelNoAtivo } from './ativo-permissoes.js';
import type { ResponderRecomendacaoDto } from './ativos.dto.js';
import { PERGUNTAS_QUESTIONARIO, respostasPendentes } from './questionario.js';

export interface Recomendacao {
  codigo: string;
  texto: string;
}

const PESSOA_RESUMO = {
  select: { id: true, nome: true, email: true },
} as const;

/** O que é preciso ler do ativo para calcular as recomendações. */
const DADOS_DO_ATIVO = {
  situacao: true,
  papel_ativo: {
    select: { tipo_papel: true, pessoa: { select: { ativo: true } } },
  },
  contextualizacao_avaliacao: { select: { respostas: true } },
} as const;

/** Tipos gravados em `decisao.tipo_decisao` ao responder uma recomendação. */
export const TIPO_RECOMENDACAO_ACEITA = 'Recomendacao_Aceita';
export const TIPO_RECOMENDACAO_REJEITADA = 'Recomendacao_Rejeitada';

const ultimaResposta = (ativoId: string) =>
  ({
    where: {
      ativo_id: ativoId,
      tipo_decisao: {
        in: [TIPO_RECOMENDACAO_ACEITA, TIPO_RECOMENDACAO_REJEITADA],
      },
    },
    orderBy: { data: 'desc' },
    include: { pessoa: PESSOA_RESUMO },
  }) satisfies Prisma.decisaoFindFirstArgs;

/**
 * Regras que detectam informação-chave ausente no cadastro (história 2).
 * Função pura: a recomendação é sempre derivada do estado atual do ativo.
 */
export function gerarRecomendacoes(
  papeis: PapelComPessoa[],
  respostas: Record<string, unknown> | null,
): Recomendacao[] {
  const lista: Recomendacao[] = [];

  if (!temOwnerAtivo(papeis)) {
    lista.push({ codigo: 'sem_owner', texto: 'Defina um Owner para o ativo.' });
  }
  // Questionário salvo em branco vale o mesmo que não preenchido.
  if (
    !respostas ||
    respostasPendentes(respostas).length === PERGUNTAS_QUESTIONARIO.length
  ) {
    lista.push({
      codigo: 'sem_questionario',
      texto: 'Preencha o questionário de avaliação.',
    });
    return lista;
  }

  const usaIa = respostas.usa_ia === true;
  const automatizada = respostas.decisao_automatizada === true;
  if ((usaIa || automatizada) && respostas.supervisao_humana !== true) {
    lista.push({
      codigo: 'sem_supervisao',
      texto:
        'Avalie a necessidade de monitoramento e supervisão humana das decisões.',
    });
  }
  if (usaIa && respostas.usa_dados_pessoais === true) {
    lista.push({
      codigo: 'ia_dados_pessoais',
      texto:
        'Revise a base legal e as proteções de dados pessoais usados pela IA.',
    });
  }
  return lista;
}

export const textoDaRecomendacao = (lista: Recomendacao[]) =>
  `${lista.map((r) => r.texto).join(' ')} Faça isso antes de publicar o ativo.`;

const trechoNaJustificativa = (lista: Recomendacao[]) =>
  `Recomendação: ${textoDaRecomendacao(lista)}`;

/**
 * A resposta grava o texto recomendado na justificativa. Se ele ainda é igual
 * ao atual, a recomendação já foi respondida; se a lista mudou, volta a valer.
 */
const jaRespondida = (
  ultima: { justificativa: string } | null,
  lista: Recomendacao[],
) => !!ultima?.justificativa.endsWith(trechoNaJustificativa(lista));

/** Recomendações de governança: a IA sugere, a decisão final é do Owner. */
@Injectable()
export class RecomendacaoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async buscar(ativoId: string) {
    const ativo = await this.prisma.ativo.findUniqueOrThrow({
      where: { id: ativoId },
      select: DADOS_DO_ATIVO,
    });
    const ultima = await this.prisma.decisao.findFirst(ultimaResposta(ativoId));

    const recomendacoes =
      ativo.situacao === 'Descontinuado'
        ? []
        : gerarRecomendacoes(
            ativo.papel_ativo,
            (ativo.contextualizacao_avaliacao?.respostas ?? null) as Record<
              string,
              unknown
            > | null,
          );
    return {
      recomendacoes,
      texto: recomendacoes.length ? textoDaRecomendacao(recomendacoes) : null,
      ultima_resposta: ultima,
      respondida: jaRespondida(ultima, recomendacoes),
    };
  }

  /**
   * Aceitar ou rejeitar é ato humano do Owner (ou Admin) e vira decisão
   * append-only. Não altera a situação do ativo. A recomendação é recalculada
   * no servidor; o cliente só informa a ação e a justificativa. A mesma lista
   * de recomendações só pode ser respondida uma vez.
   */
  responder(
    ativoId: string,
    dto: ResponderRecomendacaoDto,
    usuario: UsuarioAutenticado,
  ) {
    const usuarioId = usuario.id;
    return this.prisma.$transaction(async (tx) => {
      await exigirPapelNoAtivo(tx, ativoId, usuario, ['Owner']);
      const ativo = await tx.ativo.findUniqueOrThrow({
        where: { id: ativoId },
        select: DADOS_DO_ATIVO,
      });
      if (ativo.situacao === 'Descontinuado') {
        throw new ConflictException(
          'Ativo descontinuado não recebe novas decisões',
        );
      }
      const recomendacoes = gerarRecomendacoes(
        ativo.papel_ativo,
        (ativo.contextualizacao_avaliacao?.respostas ?? null) as Record<
          string,
          unknown
        > | null,
      );
      if (!recomendacoes.length) {
        throw new ConflictException('Nenhuma recomendação pendente');
      }
      const ultima = await tx.decisao.findFirst(ultimaResposta(ativoId));
      if (jaRespondida(ultima, recomendacoes)) {
        throw new ConflictException('Esta recomendação já foi respondida');
      }

      const aceita = dto.acao === 'Aceitar';
      const decisao = await tx.decisao.create({
        data: {
          ativo_id: ativoId,
          responsavel_id: usuarioId,
          tipo_decisao: aceita
            ? TIPO_RECOMENDACAO_ACEITA
            : TIPO_RECOMENDACAO_REJEITADA,
          // Aceitar pede adequação; rejeitar assume o risco de não seguir.
          resultado_decisao: aceita ? 'Adequacao_Solicitada' : 'Risco_Aceito',
          justificativa: `${dto.justificativa}\n\n${trechoNaJustificativa(recomendacoes)}`,
        },
        include: { pessoa: PESSOA_RESUMO },
      });
      await this.auditoria.registrar(tx, {
        usuarioId,
        tabela: 'decisao',
        novo: decisao,
        motivo: `Recomendação ${aceita ? 'aceita' : 'rejeitada'}: ${recomendacoes
          .map((r) => r.codigo)
          .join(', ')}`,
      });
      return decisao;
    });
  }
}
