import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { vi } from 'vitest';
import { AtivoDetalhesService } from './ativo-detalhes.service.js';

const dono = { id: 'u-owner', email: 'o@x.com', papel: 'Usuario' as const };
const admin = { id: 'u-admin', email: 'a@x.com', papel: 'Admin' as const };
const dto = {
  tipo_decisao: 'Uso',
  justificativa: 'ok',
  resultado_decisao: 'Aprovado',
};

const COMPLETO = {
  usa_ia: true,
  usa_modelo_fundacional: false,
  usa_dados_pessoais: false,
  interage_com_cliente_final: false,
  decisao_automatizada: false,
  supervisao_humana: true,
};

function montar(opts: {
  situacao?: string;
  papeis?: number;
  respostas?: Record<string, unknown> | null;
}) {
  const tx = {
    ativo: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        id: 'a1',
        situacao: opts.situacao ?? 'Rascunho',
      }),
      update: vi.fn().mockResolvedValue({ id: 'a1', situacao: 'Inventariado' }),
    },
    papel_ativo: {
      count: vi.fn().mockResolvedValue(opts.papeis ?? 1),
      create: vi.fn(),
      delete: vi.fn(),
    },
    contextualizacao_avaliacao: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          opts.respostas === null
            ? null
            : { respostas: opts.respostas ?? COMPLETO },
        ),
      upsert: vi.fn().mockResolvedValue({ id: 'c1' }),
    },
    motor_enquadramento: { findUnique: vi.fn(), upsert: vi.fn() },
    decisao: { create: vi.fn().mockResolvedValue({ id: 'd1' }) },
  };
  const prisma = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const auditoria = { registrar: vi.fn() };
  const service = new AtivoDetalhesService(prisma as never, auditoria as never);
  return { service, tx, auditoria };
}

describe('registrarDecisao', () => {
  it('nega quem não é Owner do ativo (403) e não grava', async () => {
    const { service, tx } = montar({ papeis: 0 });
    await expect(service.registrarDecisao('a1', dto, dono)).rejects.toThrow(
      ForbiddenException,
    );
    expect(tx.decisao.create).not.toHaveBeenCalled();
  });

  it('Admin decide sem ser Owner', async () => {
    const { service, tx } = montar({ papeis: 0 });
    await service.registrarDecisao('a1', dto, admin);
    expect(tx.decisao.create).toHaveBeenCalled();
  });

  it('aprovação inventaria o ativo e audita decisão e ativo', async () => {
    const { service, tx, auditoria } = montar({});
    await service.registrarDecisao('a1', dto, dono);
    expect(tx.ativo.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { situacao: 'Inventariado' },
    });
    expect(auditoria.registrar).toHaveBeenCalledTimes(2);
  });

  it('rejeição não muda a situação', async () => {
    const { service, tx } = montar({});
    await service.registrarDecisao(
      'a1',
      { ...dto, resultado_decisao: 'Rejeitado' },
      dono,
    );
    expect(tx.ativo.update).not.toHaveBeenCalled();
  });

  it('aprovar sem questionário preenchido dá 409', async () => {
    const { service, tx } = montar({ respostas: null });
    await expect(service.registrarDecisao('a1', dto, dono)).rejects.toThrow(
      ConflictException,
    );
    expect(tx.decisao.create).not.toHaveBeenCalled();
  });

  it.each([
    ['em branco', { origens: {} }, 'faltam 6 respostas'],
    ['parcial', { ...COMPLETO, usa_ia: undefined }, 'falta 1 resposta'],
    [
      'sem o modelo fundacional usado',
      { ...COMPLETO, usa_modelo_fundacional: true },
      'falta 1 resposta',
    ],
  ])('aprovar com questionário %s dá 409', async (_, respostas, mensagem) => {
    const { service, tx } = montar({ respostas });
    await expect(service.registrarDecisao('a1', dto, dono)).rejects.toThrow(
      mensagem,
    );
    expect(tx.decisao.create).not.toHaveBeenCalled();
  });

  it('rejeitar não exige questionário', async () => {
    const { service, tx } = montar({ respostas: null });
    await service.registrarDecisao(
      'a1',
      { ...dto, resultado_decisao: 'Rejeitado' },
      dono,
    );
    expect(tx.decisao.create).toHaveBeenCalled();
  });

  it('ativo descontinuado não recebe decisão (409)', async () => {
    const { service } = montar({ situacao: 'Descontinuado' });
    await expect(service.registrarDecisao('a1', dto, dono)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('ativo descontinuado é só leitura, inclusive para Admin', () => {
  it.each([
    [
      'adicionar papel',
      (s: AtivoDetalhesService) =>
        s.adicionarPapel('a1', { pessoa_id: 'p', tipo_papel: 'Owner' }, admin),
    ],
    [
      'remover papel',
      (s: AtivoDetalhesService) => s.removerPapel('a1', 'p1', admin),
    ],
    [
      'salvar questionário',
      (s: AtivoDetalhesService) =>
        s.salvarContextualizacao('a1', { respostas: COMPLETO }, admin),
    ],
    [
      'definir trilha',
      (s: AtivoDetalhesService) =>
        s.salvarEnquadramento('a1', { trilha_governanca: 'T' }, admin.id),
    ],
  ])('%s dá 409', async (_, acao) => {
    const { service, auditoria } = montar({ situacao: 'Descontinuado' });
    await expect(acao(service)).rejects.toThrow(ConflictException);
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });
});

describe('salvarContextualizacao', () => {
  it('aceita rascunho parcial', async () => {
    const { service, tx } = montar({});
    await service.salvarContextualizacao(
      'a1',
      { respostas: { usa_ia: true } },
      dono,
    );
    expect(tx.contextualizacao_avaliacao.upsert).toHaveBeenCalled();
  });

  it('recusa resposta que não é booleana', () => {
    const { service } = montar({});
    expect(() =>
      service.salvarContextualizacao(
        'a1',
        { respostas: { usa_ia: 'sim' } },
        dono,
      ),
    ).toThrow(BadRequestException);
  });
});

describe('papéis', () => {
  it('só Owner adiciona papel', async () => {
    const { service } = montar({ papeis: 0 });
    await expect(
      service.adicionarPapel(
        'a1',
        { pessoa_id: 'p', tipo_papel: 'Steward' },
        dono,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
