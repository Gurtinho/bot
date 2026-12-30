import { enfileirar } from './fila.js';
import { registrar } from './saude.js';
import { movimentacoes } from './sources/camara.js';
import { notasNacionais } from './sources/nacional.js';
import { notasTecnicas } from './sources/nfe.js';
import { nfse } from './sources/nfse.js';
import { carregar, salvar } from './state.js';
import type { Alerta } from './types.js';

/** Executa cada fonte isolada: uma falha não derruba as outras. */
export async function coletar(): Promise<Alerta[]> {
  const fontes = { notasTecnicas, notasNacionais, nfse, movimentacoes };
  const out: Alerta[] = [];
  for (const [nome, fn] of Object.entries(fontes)) {
    try {
      out.push(...(await fn()));
      if (nome === 'movimentacoes') registrar('Câmara dos Deputados', null);
    } catch (e) {
      registrar(nome === 'movimentacoes' ? 'Câmara dos Deputados' : nome, (e as Error).message);
    }
  }
  return out;
}

/** Origem de um id (ex.: "dfe:Nfe:Schemas:"), para reconhecer uma fonte ou seção que nunca foi lida. */
const grupo = (id: string) => `${id.split(':').slice(0, id.startsWith('dfe:') ? 3 : /^(camara|nac):/.test(id) ? 2 : 1).join(':')}:`;

/** Família de numeração: NF-e/NFC-e, CT-e e MDF-e têm cada um a sua NT 2026.001. */
export function familia(a: Alerta): 'nfe' | 'cte' | 'mdfe' {
  if (a.id.startsWith('dfe:Mdfe') || (a.id.startsWith('nac:') && /MDF-?e/i.test(a.titulo))) return 'mdfe';
  return /^(dfe:Cte|nac:CT-e)/.test(a.id) ? 'cte' : 'nfe';
}

/** Número "2026.001" de uma NT. Schemas e tabelas que só citam a NT no título não contam. */
export function numeroNT(a: Alerta): string | null {
  if (!/^(dfe:\w+:Notas Técnicas:|nac:)/.test(a.id)) return null;
  const m = /(?:nota t[eé]cnica|\bNT)\D{0,12}(20\d\d)[. ](\d{3})(?!\d)/i.exec(a.titulo.replace(/_/g, ' '));
  return m && `${m[1]}.${m[2]}`;
}

/** Identifica a mesma NT publicada em portais diferentes (ex.: nacional e SVRS), pelo número e versão. */
export function chaveNT(a: Alerta): string | null {
  const n = numeroNT(a);
  if (!n) return null;
  const v = /\bv\.?\s*(\d+\.\d+)/i.exec(a.titulo.replace(/_/g, ' '))?.[1];
  return `nt:${familia(a)}:${n}:${Number(v ?? 1).toFixed(2)}`;
}

/** O mesmo documento sai em vários portais: vira um alerta só, citando todos os tipos de nota. */
export function juntar(alertas: Alerta[]): Alerta[] {
  const unicos = new Map<string, { a: Alerta; docs: Set<string>; categoria: string }>();
  for (const a of alertas) {
    const chave = chaveNT(a) ?? (a.id.startsWith('dfe:') ? `${a.titulo.toLowerCase()}|${a.data}` : a.id);
    const [doc = '', categoria = ''] = a.fonte.split(' – ');
    const u = unicos.get(chave);
    if (!u) unicos.set(chave, { a, docs: new Set([doc]), categoria });
    else {
      u.docs.add(doc);
      if (categoria.includes('RTC')) u.categoria = categoria; // se algum portal marca como reforma, vale
    }
  }
  return [...unicos.values()].map(({ a, docs, categoria }) => ({ ...a, fonte: `${[...docs].join(', ')} – ${categoria}` }));
}

/** Seção do portal SVRS que sempre existiu e sumiu da página (ex.: "Schemas"): sinal de layout alterado. */
function conferirSecoes(conhecidos: Set<string>, todos: Alerta[]) {
  const lidos = new Set(todos.map((a) => grupo(a.id)));
  for (const g of conhecidos) {
    const [tipo, doc, secao] = g.split(':');
    // Se a página inteira falhou, a própria fonte já registrou o erro.
    if (tipo !== 'dfe' || !secao || ![...lidos].some((x) => x.startsWith(`dfe:${doc}:`))) continue;
    registrar(`Portal SVRS ${doc} – ${secao}`, lidos.has(g) ? null : 'a seção sumiu da página');
  }
}

/** Põe na fila de envio só o que é novo. Na 1ª execução apenas "semeia" o estado, sem notificar. */
export async function novos(): Promise<{ alertas: Alerta[]; todos: Alerta[]; primeira: boolean }> {
  const state = await carregar();
  const todos = await coletar();
  const vistos = new Set(state?.vistos ?? []);
  // NTs já conhecidas por qualquer portal não são avisadas de novo quando aparecem em outro.
  for (const a of todos) {
    const k = vistos.has(a.id) && chaveNT(a);
    if (k) vistos.add(k);
  }
  const alertas = todos.filter((a) => !vistos.has(a.id));
  // Fonte/seção recém-ligada só é semeada, senão o histórico inteiro cairia no canal de uma vez.
  const conhecidos = new Set([...vistos].map(grupo));
  conferirSecoes(conhecidos, todos);
  const avisar = alertas.filter((a) => conhecidos.has(grupo(a.id)) && !vistos.has(chaveNT(a) ?? ''));
  const chaves = alertas.map(chaveNT).filter((k): k is string => !!k);
  const saida = state ? juntar(avisar) : [];
  await enfileirar(saida); // antes de marcar como visto: se cair aqui, repete em vez de perder
  await salvar({ vistos: [...new Set([...vistos, ...alertas.map((a) => a.id), ...chaves])] });
  return { alertas: saida, todos, primeira: !state };
}
