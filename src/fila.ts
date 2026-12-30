import { gravarJson, lerJson } from './arquivo.js';
import type { Canais } from './canais.js';
import type { Alerta } from './types.js';

const ARQUIVO = 'data/fila.json';
const VALIDADE_MS = 7 * 24 * 60 * 60_000;

/** servidores = guildIds que ainda não receberam; null = ainda não resolvido. */
interface Item { a: Alerta; servidores: string[] | null; criado: number }

/** Guarda os avisos ANTES de marcá-los como vistos, para nunca se perderem se o envio falhar. */
export async function enfileirar(alertas: Alerta[]) {
  if (!alertas.length) return;
  const fila = await lerJson<Item[]>(ARQUIVO, []);
  const ja = new Set(fila.map((i) => i.a.id));
  const novos = alertas.filter((a) => !ja.has(a.id)).map((a) => ({ a, servidores: null, criado: Date.now() }));
  await gravarJson(ARQUIVO, [...fila, ...novos]);
}

export const naFila = async () => (await lerJson<Item[]>(ARQUIVO, [])).length;

export interface Entrega<M> {
  enviados: { a: Alerta; msgs: M[] }[];
  /** guildId -> erro */
  falhas: Map<string, string>;
  vencidos: Alerta[];
}

/** Tenta entregar a fila. O que falhar fica para a próxima checagem, só no servidor que falhou. */
export async function entregar<M>(canais: Canais, enviar: (canalId: string, a: Alerta) => Promise<M>): Promise<Entrega<M>> {
  const r: Entrega<M> = { enviados: [], falhas: new Map(), vencidos: [] };
  let fila = await lerJson<Item[]>(ARQUIVO, []);
  if (!Object.keys(canais).length) return r;
  for (const item of [...fila]) {
    const msgs: M[] = [];
    // Servidor removido do /config sai da fila; canal trocado passa a valer o novo.
    item.servidores = (item.servidores ?? Object.keys(canais)).filter((g) => canais[g]);
    for (const g of [...item.servidores]) {
      if (r.falhas.has(g)) continue; // já falhou nesta rodada: não insiste e mantém a ordem
      try {
        msgs.push(await enviar(canais[g]!, item.a));
        item.servidores = item.servidores.filter((x) => x !== g);
        await gravarJson(ARQUIVO, fila);
      } catch (e) {
        r.falhas.set(g, (e as Error).message);
      }
    }
    if (msgs.length) r.enviados.push({ a: item.a, msgs });
    const venceu = item.servidores.length > 0 && Date.now() - item.criado > VALIDADE_MS;
    if (venceu) r.vencidos.push(item.a);
    if (!item.servidores.length || venceu) fila = fila.filter((x) => x !== item);
    await gravarJson(ARQUIVO, fila);
  }
  return r;
}
