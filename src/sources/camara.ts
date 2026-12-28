import { PROPOSICOES } from '../config.js';
import { getJson } from '../http.js';
import type { Alerta } from '../types.js';

const API = 'https://dadosabertos.camara.leg.br/api/v2';

interface Prop {
  id: number;
  siglaTipo: string;
  numero: number;
  ano: number;
  ementa: string;
  statusProposicao?: {
    dataHora: string;
    sequencia: number;
    siglaOrgao: string;
    descricaoSituacao: string;
    descricaoTramitacao: string;
    despacho: string;
    url?: string;
  };
}

const nome = (p: Prop) => `${p.siglaTipo} ${p.numero}/${p.ano}`;
const link = (id: number) => `https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${id}`;

/** Resolve uma proposição pelo número e devolve o detalhe (com statusProposicao). */
async function detalhe(sigla: string, numero: number, ano: number): Promise<Prop | null> {
  const lista = await getJson<{ dados: { id: number }[] }>(
    `${API}/proposicoes?siglaTipo=${sigla}&numero=${numero}&ano=${ano}`,
  );
  const id = lista.dados[0]?.id;
  if (!id) return null;
  return (await getJson<{ dados: Prop }>(`${API}/proposicoes/${id}`)).dados;
}

/** Alerta a cada nova movimentação (tramitação) das proposições-chave. */
export async function movimentacoes(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const w of PROPOSICOES) {
    const p = await detalhe(w.sigla, w.numero, w.ano);
    const s = p?.statusProposicao;
    if (!p || !s) continue;
    out.push({
      id: `camara:mov:${p.id}:${s.sequencia}`,
      fonte: 'Câmara – tramitação',
      titulo: `${nome(p)} — ${s.descricaoSituacao}`,
      descricao: `**${w.apelido}**\n${s.descricaoTramitacao}${s.despacho ? `: ${s.despacho}` : ''}`,
      url: link(p.id),
      data: s.dataHora,
    });
  }
  return out;
}
