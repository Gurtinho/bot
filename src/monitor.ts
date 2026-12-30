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
    try { out.push(...(await fn())); } catch (e) { console.error(`[${nome}]`, (e as Error).message); }
  }
  return out;
}

/** Origem de um id (ex.: "dfe:Nfe:Schemas:"), para reconhecer uma fonte ou seção que nunca foi lida. */
const grupo = (id: string) => `${id.split(':').slice(0, id.startsWith('dfe:') ? 3 : /^(camara|nac):/.test(id) ? 2 : 1).join(':')}:`;

/** Identifica a mesma NT publicada em portais diferentes (ex.: nacional e SVRS), pelo número e versão. */
export function chaveNT(a: Alerta): string | null {
  if (!/^(dfe|nac):/.test(a.id)) return null;
  const m = /(?:nota t[eé]cnica|\bNT)\D{0,12}(20\d\d\.\d{3})(?:.{0,60}?\bv\.?\s*(\d+\.\d+))?/i.exec(a.titulo);
  if (!m) return null;
  const familia = /^(dfe:Cte|nac:CT-e)/.test(a.id) ? 'cte' : a.id.startsWith('dfe:Mdfe') ? 'mdfe' : 'nfe';
  return `nt:${familia}:${m[1]}:${Number(m[2] ?? 1).toFixed(2)}`;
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

/** Devolve só o que é novo. Na 1ª execução apenas "semeia" o estado, sem notificar. */
export async function novos(): Promise<{ alertas: Alerta[]; primeira: boolean }> {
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
  const avisar = alertas.filter((a) => conhecidos.has(grupo(a.id)) && !vistos.has(chaveNT(a) ?? ''));
  const chaves = alertas.map(chaveNT).filter((k): k is string => !!k);
  await salvar({ vistos: [...new Set([...vistos, ...alertas.map((a) => a.id), ...chaves])] });
  return { alertas: state ? juntar(avisar) : [], primeira: !state };
}
