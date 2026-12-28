import { movimentacoes } from './sources/camara.js';
import { notasTecnicas } from './sources/nfe.js';
import { carregar, salvar } from './state.js';
import type { Alerta } from './types.js';

/** Executa cada fonte isolada: uma falha não derruba as outras. */
export async function coletar(): Promise<Alerta[]> {
  const fontes = { notasTecnicas, movimentacoes };
  const out: Alerta[] = [];
  for (const [nome, fn] of Object.entries(fontes)) {
    try { out.push(...(await fn())); } catch (e) { console.error(`[${nome}]`, (e as Error).message); }
  }
  return out;
}

/** Origem de um id (ex.: "dfe:Nfe:Schemas:"), para reconhecer uma fonte ou seção que nunca foi lida. */
const grupo = (id: string) => `${id.split(':').slice(0, id.startsWith('dfe:') ? 3 : id.startsWith('camara:') ? 2 : 1).join(':')}:`;

/** O mesmo documento sai nos portais de NF-e, NFC-e, CT-e e MDF-e: vira um alerta só, citando todos. */
export function juntar(alertas: Alerta[]): Alerta[] {
  const unicos = new Map<string, { a: Alerta; docs: Set<string>; categoria: string }>();
  for (const a of alertas) {
    const chave = a.id.startsWith('dfe:') ? `${a.titulo.toLowerCase()}|${a.data}` : a.id;
    const [doc = '', categoria = ''] = a.fonte.split(' – ');
    const u = unicos.get(chave);
    if (!u) unicos.set(chave, { a, docs: new Set([doc]), categoria });
    else {
      u.docs.add(doc);
      if (categoria.includes('RTC')) u.categoria = categoria; // se algum portal marca como reforma, vale
    }
  }
  return [...unicos.values()].map(({ a, docs, categoria }) =>
    a.id.startsWith('dfe:') ? { ...a, fonte: `${[...docs].join(', ')} – ${categoria}` } : a,
  );
}

/** Devolve só o que é novo. Na 1ª execução apenas "semeia" o estado, sem notificar. */
export async function novos(): Promise<{ alertas: Alerta[]; primeira: boolean }> {
  const state = await carregar();
  const todos = await coletar();
  const vistos = new Set(state?.vistos ?? []);
  const alertas = todos.filter((a) => !vistos.has(a.id));
  await salvar({ vistos: [...vistos, ...alertas.map((a) => a.id)] });
  // Fonte/seção recém-ligada só é semeada, senão o histórico inteiro cairia no canal de uma vez.
  const conhecidos = new Set([...vistos].map(grupo));
  return { alertas: state ? juntar(alertas.filter((a) => conhecidos.has(grupo(a.id)))) : [], primeira: !state };
}
