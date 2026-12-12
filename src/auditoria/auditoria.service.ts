import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { paginar, type PaginacaoQueryDto } from '../common/paginacao.dto.js';
import {
  PrismaService,
  type TransactionClient,
} from '../prisma/prisma.service.js';

interface Registro {
  usuarioId: string;
  tabela: string;
  antigo?: unknown;
  novo?: unknown;
  motivo?: string;
}

interface FiltrosAuditoria extends PaginacaoQueryDto {
  tabela?: string;
  usuario_id?: string;
  de?: string;
  ate?: string;
}

// Serializa para JSON removendo campos sensíveis.
const paraJson = (valor: unknown) =>
  valor === undefined
    ? undefined
    : (JSON.parse(
        JSON.stringify(valor, (chave, v) =>
          chave === 'senha_hash' ? undefined : v,
        ),
      ) as Prisma.InputJsonValue);

/** Ativo a que o registro se refere: o próprio ou o dono do sub-recurso. */
function ativoDoRegistro(log: {
  tabela_afetada: string;
  valor_antigo: Prisma.JsonValue;
  valor_novo: Prisma.JsonValue;
}) {
  const valor = (log.valor_novo ?? log.valor_antigo) as Record<
    string,
    unknown
  > | null;
  const id = log.tabela_afetada === 'ativo' ? valor?.id : valor?.ativo_id;
  return typeof id === 'string' ? id : null;
}

@Injectable()
export class AuditoriaService {
  constructor(private readonly prisma: PrismaService) {}

  /** Deve ser chamado dentro da mesma transação da alteração auditada. */
  registrar(tx: TransactionClient, r: Registro) {
    return tx.log_auditoria.create({
      data: {
        usuario_id: r.usuarioId,
        tabela_afetada: r.tabela,
        valor_antigo: paraJson(r.antigo),
        valor_novo: paraJson(r.novo),
        motivo: r.motivo,
      },
    });
  }

  async listar(filtros: FiltrosAuditoria) {
    const where: Prisma.log_auditoriaWhereInput = {
      tabela_afetada: filtros.tabela,
      usuario_id: filtros.usuario_id,
      data_alteracao: {
        gte: filtros.de && new Date(filtros.de),
        lte: filtros.ate && new Date(filtros.ate),
      },
    };
    const [logs, total] = await this.prisma.$transaction([
      this.prisma.log_auditoria.findMany({
        where,
        orderBy: { data_alteracao: 'desc' },
        include: { pessoa: { select: { id: true, nome: true, email: true } } },
        ...paginar(filtros),
      }),
      this.prisma.log_auditoria.count({ where }),
    ]);

    // Papéis, questionário e decisões só guardam o id do ativo: o nome é
    // acrescentado aqui para o registro ser legível. Ativo removido fica null.
    const ids = logs.map(ativoDoRegistro);
    const ativos = await this.prisma.ativo.findMany({
      where: { id: { in: [...new Set(ids.filter((id) => id !== null))] } },
      select: { id: true, nome: true },
    });
    const porId = new Map(ativos.map((a) => [a.id, a]));
    const dados = logs.map((log, i) => ({
      ...log,
      ativo: porId.get(ids[i] ?? '') ?? null,
    }));
    return { dados, total, pagina: filtros.pagina, limite: filtros.limite };
  }
}
