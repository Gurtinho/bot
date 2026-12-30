import { createHash } from 'node:crypto';
import { gravarJson, lerJson } from './arquivo.js';
import { identificar, proximos, versaoMaior } from './prazos.js';
import type { Alerta } from './types.js';

const ARQUIVO = 'data/acompanhamento.json';

export type Situacao = 'aberta' | 'vendo' | 'pronto' | 'nao_afeta' | 'substituida';
export interface Item {
  titulo: string;
  fonte: string;
  situacao: Situacao;
  /** Quem clicou por último. */
  quem?: string;
  mudou: number;
  criado: number;
  canal: string;
  msg: string;
  /** Número da nota sem versão (ex.: "nfe:2026.007"), para achar prazos e versões. */
  chave?: string;
  versao?: string;
}
/** guildId -> código do aviso -> situação */
type Tudo = Record<string, Record<string, Item>>;

// Um acesso por vez: dois cliques juntos não podem apagar um ao outro.
let vez: Promise<unknown> = Promise.resolve();
function comTrava<T>(fn: (t: Tudo) => T | Promise<T>): Promise<T> {
  const r = vez.then(async () => {
    const t = await lerJson<Tudo>(ARQUIVO, {});
    const v = await fn(t);
    await gravarJson(ARQUIVO, t);
    return v;
  });
  vez = r.catch(() => {});
  return r;
}

export const acompanhavel = (a: Alerta) => !/^(prazo|camara):/.test(a.id);

/** Mesmo código para a mesma nota e versão, venha de que portal vier. */
export function codigo(a: Alerta): string {
  const i = identificar(a);
  return createHash('sha1').update(i ? `${i.chave}:${i.versao}` : a.id).digest('hex').slice(0, 12);
}

export const situacaoDe = async (guild: string, cod: string): Promise<Item | undefined> => (await lerJson<Tudo>(ARQUIVO, {}))[guild]?.[cod];

/** Começa a acompanhar um aviso enviado. Versão nova encerra a pendência da versão anterior. */
export function registrarAviso(guild: string, a: Alerta, canal: string, msg: string): Promise<Item> {
  return comTrava((t) => {
    const g = (t[guild] ??= {});
    const cod = codigo(a);
    if (g[cod]) return g[cod]!;
    const i = identificar(a);
    if (i)
      for (const v of Object.values(g))
        if (v.chave === i.chave && (v.situacao === 'aberta' || v.situacao === 'vendo') && versaoMaior(i.versao, v.versao ?? '0'))
          Object.assign(v, { situacao: 'substituida', mudou: Date.now() });
    const agora = Date.now();
    return (g[cod] = { titulo: a.titulo, fonte: a.fonte, situacao: 'aberta', mudou: agora, criado: agora, canal, msg, ...i });
  });
}

/** Aplica o clique. Clicar de novo no mesmo botão, a mesma pessoa, desfaz. */
export function mudar(guild: string, cod: string, nova: Situacao, quem: string): Promise<Item | null> {
  return comTrava((t) => {
    const i = t[guild]?.[cod];
    if (!i) return null;
    const desfaz = i.situacao === nova && i.quem === quem;
    i.situacao = desfaz ? 'aberta' : nova;
    if (desfaz) delete i.quem; else i.quem = quem;
    i.mudou = Date.now();
    return i;
  });
}

const TEXTO: Record<Situacao, (q: string) => string> = {
  aberta: () => '🆕 Ninguém pegou ainda',
  vendo: (q) => `👀 ${q} está vendo`,
  pronto: (q) => `✅ ${q} marcou como pronto`,
  nao_afeta: (q) => `🚫 ${q} marcou que não nos afeta`,
  substituida: () => '♻️ Saiu versão mais nova desta nota',
};
export const textoSituacao = (i: Item) =>
  `${TEXTO[i.situacao](i.quem ? `<@${i.quem}>` : 'Alguém')}${i.situacao === 'aberta' ? '' : ` <t:${Math.floor(i.mudou / 1000)}:R>`}`;

/** Lista do /pendentes: sem dono primeiro; dentro de cada grupo, prazo mais próximo e depois mais antigo. */
export async function pendentes(guild: string, max = 3900): Promise<{ texto: string; abertas: number; vendo: number; resolvidas: number }> {
  const itens = Object.values((await lerJson<Tudo>(ARQUIVO, {}))[guild] ?? {});
  const prazos = new Map<string, { data: string; dias: number; fase: string }>();
  for (const p of await proximos()) if (!prazos.has(p.chave)) prazos.set(p.chave, p);
  const prazo = (i: Item) => (i.chave ? prazos.get(i.chave) : undefined);
  const ordenar = (s: Situacao) =>
    itens.filter((i) => i.situacao === s).sort((x, y) => (prazo(x)?.dias ?? Infinity) - (prazo(y)?.dias ?? Infinity) || x.criado - y.criado);
  const linha = (i: Item) => {
    const p = prazo(i);
    const quando = p && (p.dias === 0 ? 'hoje' : p.dias === 1 ? 'amanhã' : `em ${p.dias} dias`);
    return [
      `• [${i.titulo.slice(0, 90).replace(/[[\]]/g, '')}](https://discord.com/channels/${guild}/${i.canal}/${i.msg})`,
      i.fonte.split(' – ')[0],
      i.situacao === 'vendo' ? `<@${i.quem}>` : `desde <t:${Math.floor(i.criado / 1000)}:d>`,
      p && `⏰ ${p.fase === 'outro' ? 'prazo' : p.fase} ${p.data} (${quando})`,
    ].filter(Boolean).join(' · ');
  };
  const [abertas, vendo] = [ordenar('aberta'), ordenar('vendo')];
  const linhas = [
    ...(abertas.length ? [`**🆕 Ninguém pegou (${abertas.length})**`, ...abertas.map(linha)] : []),
    ...(vendo.length ? [`${abertas.length ? '\n' : ''}**👀 Em andamento (${vendo.length})**`, ...vendo.map(linha)] : []),
  ];
  let texto = '';
  let n = 0;
  for (const l of linhas) {
    if (texto.length + l.length + 1 > max) break;
    texto += `${l}\n`;
    n++;
  }
  if (n < linhas.length) texto += `…e mais ${linhas.slice(n).filter((l) => l.startsWith('•')).length}.`;
  const semana = Date.now() - 7 * 86_400_000;
  const resolvidas = itens.filter((i) => (i.situacao === 'pronto' || i.situacao === 'nao_afeta') && i.mudou > semana).length;
  return { texto: texto.trim(), abertas: abertas.length, vendo: vendo.length, resolvidas };
}
