import { PALAVRAS_CHAVE, PROPOSICOES } from '../config.js';
import { getJson } from '../http.js';
import { cortar } from '../texto.js';
import type { Alerta } from '../types.js';

const API = 'https://dadosabertos.camara.leg.br/api/v2';

interface Prop {
  id: number;
  siglaTipo: string;
  numero: number;
  ano: number;
  ementa: string;
  dataApresentacao?: string;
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

/** Descobre proposições novas que citam a reforma (PLPs, PECs, MPVs de ajuste etc.). */
export async function novasProposicoes(): Promise<Alerta[]> {
  const desde = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const vistos = new Map<number, Prop>();
  for (const kw of PALAVRAS_CHAVE.slice(0, 4)) {
    const r = await getJson<{ dados: Prop[] }>(
      `${API}/proposicoes?keywords=${encodeURIComponent(kw)}&dataInicio=${desde}&ordem=DESC&ordenarPor=id&itens=30`,
    );
    for (const p of r.dados) vistos.set(p.id, p);
  }
  return [...vistos.values()].map((p) => ({
    id: `camara:nova:${p.id}`,
    fonte: 'Câmara – nova proposição',
    titulo: nome(p),
    descricao: cortar(p.ementa, 600),
    url: link(p.id),
    data: p.dataApresentacao,
  }));
}
