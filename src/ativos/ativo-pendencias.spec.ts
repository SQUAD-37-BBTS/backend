import { pendenciasDe } from './ativo-pendencias.js';
import { respostasPendentes } from './questionario.js';

const COMPLETO = {
  usa_ia: true,
  usa_modelo_fundacional: false,
  usa_dados_pessoais: false,
  interage_com_cliente_final: false,
  decisao_automatizada: false,
  supervisao_humana: true,
};
const owner = (ativo: boolean) => [{ tipo_papel: 'Owner', pessoa: { ativo } }];
const ativo = {
  situacao: 'Rascunho',
  papel_ativo: owner(true),
  contextualizacao_avaliacao: { respostas: COMPLETO } as {
    respostas: unknown;
  } | null,
};

describe('pendenciasDe', () => {
  it('cadastro completo não tem pendência', () => {
    expect(pendenciasDe(ativo)).toEqual([]);
  });

  it('Owner desativado deixa o ativo sem Owner', () => {
    expect(pendenciasDe({ ...ativo, papel_ativo: owner(false) })).toEqual([
      'sem_owner',
    ]);
  });

  it('questionário ausente ou incompleto é pendência', () => {
    for (const contextualizacao_avaliacao of [
      null,
      { respostas: {} },
      { respostas: { ...COMPLETO, supervisao_humana: undefined } },
    ]) {
      expect(pendenciasDe({ ...ativo, contextualizacao_avaliacao })).toEqual([
        'sem_questionario',
      ]);
    }
  });

  it('ativo descontinuado não gera pendência', () => {
    expect(
      pendenciasDe({
        situacao: 'Descontinuado',
        papel_ativo: [],
        contextualizacao_avaliacao: null,
      }),
    ).toEqual([]);
  });
});

describe('respostasPendentes', () => {
  it('exige o modelo só de quem usa modelo fundacional', () => {
    const usa = { ...COMPLETO, usa_modelo_fundacional: true };
    expect(respostasPendentes(COMPLETO)).toEqual([]);
    expect(respostasPendentes(usa)).toEqual(['modelo_fundacional']);
    expect(
      respostasPendentes({ ...usa, modelo_fundacional: { id: 'm1' } }),
    ).toEqual([]);
    // Formato antigo, em texto livre (dados do seed).
    expect(
      respostasPendentes({ ...usa, modelo_fundacional: 'Claude Sonnet' }),
    ).toEqual([]);
  });
});
