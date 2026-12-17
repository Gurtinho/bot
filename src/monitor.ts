import { movimentacoes, novasProposicoes } from './sources/camara.js';
import { notasTecnicas } from './sources/nfe.js';
import { noticias } from './sources/rss.js';
import { carregar, salvar } from './state.js';
import type { Alerta } from './types.js';

/** Executa cada fonte isolada: uma falha não derruba as outras. */
export async function coletar(): Promise<Alerta[]> {
  const fontes = { movimentacoes, novasProposicoes, noticias, notasTecnicas };
  const out: Alerta[] = [];
  for (const [nome, fn] of Object.entries(fontes)) {
    try { out.push(...(await fn())); } catch (e) { console.error(`[${nome}]`, (e as Error).message); }
  }
  return out;
}

/** Devolve só o que é novo. Na 1ª execução apenas "semeia" o estado, sem notificar. */
export async function novos(): Promise<{ alertas: Alerta[]; primeira: boolean }> {
  const state = await carregar();
  const todos = await coletar();
  const vistos = new Set(state?.vistos ?? []);
  const alertas = todos.filter((a) => !vistos.has(a.id));
  await salvar({ vistos: [...vistos, ...alertas.map((a) => a.id)] });
  return { alertas: state ? alertas : [], primeira: !state };
}
