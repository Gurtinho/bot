import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { baixarFazenda } from '../http.js';

export const PORTAIS = {
  'NF-e': 'https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx',
  'CT-e': 'https://www.cte.fazenda.gov.br/portal/disponibilidade.aspx',
} as const;

const ARQUIVO = 'data/sefaz.json';
// Consultas seguidas necessárias para abrir ou fechar um incidente (evita alerta por oscilação).
const CONFIRMACOES = 2;
// Colunas que não impedem emitir documento.
const IGNORAR = /Cadastro|Tempo/i;

export interface Leitura { chave: string; fora: string[] }

const texto = (s: string) =>
  s.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').trim();

/** Lê a tabela de disponibilidade: por autorizador, os serviços com bolinha vermelha. */
export function interpretar(html: string, doc: string): Leitura[] {
  const i = html.indexOf('gdvDisponibilidade');
  if (i < 0) return [];
  const tabela = html.slice(html.lastIndexOf('<table', i), html.indexOf('</table>', i));
  const linhas = [...tabela.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((l) =>
    [...l[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1]!),
  );
  const colunas = (linhas[0] ?? []).map((c) => texto(c).replace(/4$/, ''));
  return linhas.slice(1).flatMap((cel) => {
    const aut = texto(cel[0] ?? '');
    if (!aut || !cel.some((c) => c.includes('bola_'))) return [];
    const fora = cel.flatMap((c, n) => (/bola_vermelh/i.test(c) && !IGNORAR.test(colunas[n] ?? '') ? [colunas[n]!] : []));
    return [{ chave: `${doc} ${aut}`, fora }];
  });
}

interface Item { aberto: boolean; contagem: number; servicos: string[]; desde?: number }
export type Estado = Record<string, Item>;
export interface Mudancas { caiu: { chave: string; servicos: string[] }[]; voltou: { chave: string; minutos: number }[] }

/** Atualiza o estado com as leituras e devolve só o que mudou (caiu ou voltou). */
export function avaliar(estado: Estado, leituras: Leitura[], agora = Date.now()): Mudancas {
  const m: Mudancas = { caiu: [], voltou: [] };
  for (const { chave, fora } of leituras) {
    const item = (estado[chave] ??= { aberto: false, contagem: 0, servicos: [] });
    const ruim = fora.length > 0;
    if (ruim) item.servicos = fora;
    // contagem = quantas leituras seguidas contradizem o estado atual
    item.contagem = ruim === item.aberto ? 0 : item.contagem + 1;
    if (item.contagem < CONFIRMACOES) continue;
    item.contagem = 0;
    item.aberto = ruim;
    if (ruim) {
      item.desde = agora;
      m.caiu.push({ chave, servicos: fora });
    } else {
      m.voltou.push({ chave, minutos: Math.round((agora - (item.desde ?? agora)) / 60_000) });
    }
  }
  return m;
}

/** Consulta os portais. Se um não responder, ele é pulado (portal fora não significa SEFAZ fora). */
export async function ler(): Promise<Leitura[]> {
  const out: Leitura[] = [];
  for (const [doc, url] of Object.entries(PORTAIS)) {
    try {
      const l = interpretar((await baixarFazenda(url)).toString('utf8'), doc);
      if (!l.length) console.error(`[sefaz ${doc}] tabela não encontrada`);
      out.push(...l);
    } catch (e) {
      console.error(`[sefaz ${doc}]`, (e as Error).message);
    }
  }
  return out;
}

export async function mudancas(): Promise<Mudancas> {
  let estado: Estado = {};
  try { estado = JSON.parse(await readFile(ARQUIVO, 'utf8')); } catch { /* primeira execução */ }
  const m = avaliar(estado, await ler());
  await mkdir('data', { recursive: true });
  await writeFile(ARQUIVO, JSON.stringify(estado));
  return m;
}
