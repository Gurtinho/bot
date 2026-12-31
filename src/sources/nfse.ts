import { getText } from '../http.js';
import { registrar } from '../saude.js';
import type { Alerta } from '../types.js';
import { ehRTC, limpar } from './nfe.js';

const CAMINHO = 'pt-br/biblioteca/documentacao-tecnica';
const BASE = `https://www.gov.br/nfse/${CAMINHO}`;
// API do próprio site: só o conteúdo, sem depender da página montada.
const API = `https://www.gov.br/nfse/++api++/${CAMINHO}`;
const ESPERAS_MS = [0, 5_000, 15_000];
const PAGINAS = ['rtc', 'documentacao-atual'];

/** Página e API entregam o conteúdo como JSON escapado (\u003Ca href=...). */
const desescapar = (s: string) =>
  s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, ' ').replace(/\\"/g, '"');

const categoria = (titulo: string, arquivo: string) =>
  /esquema|xsd/i.test(`${titulo} ${arquivo}`) ? 'Schemas' : /nota t[eé]cnica/i.test(titulo) ? 'Notas Técnicas' : /anexo/i.test(titulo) ? 'Tabelas' : 'Manuais';

export function interpretarNfse(html: string, pagina: string): Alerta[] {
  const re = /<a\b[^>]*href="(https:\/\/www\.gov\.br\/nfse\/[^"]+\.(?:pdf|zip|xlsx|xsd))(?:\/view)?"[^>]*>([\s\S]*?)<\/a>/g;
  const vistos = new Map<string, Alerta>();
  for (const [, url, tituloHtml] of desescapar(html).matchAll(re)) {
    const titulo = limpar(tituloHtml!);
    const arquivo = url!.slice(url!.lastIndexOf('/') + 1);
    // Guias de uso do emissor web não mudam nada no sistema.
    if (!titulo || /^guia/i.test(titulo) || vistos.has(arquivo)) continue;
    const ymd = /(20\d\d)(\d\d)(\d\d)/.exec(arquivo);
    const rtc = pagina.endsWith('/rtc') || ehRTC(titulo);
    vistos.set(arquivo, {
      id: `nfse:${arquivo}`,
      fonte: `NFS-e – ${rtc ? 'Reforma Tributária (RTC)' : categoria(titulo, arquivo)}`,
      titulo,
      url,
      pagina,
      data: /(\d{2}\/\d{2}\/\d{4})/.exec(titulo)?.[1] ?? (ymd ? `${ymd[3]}/${ymd[2]}/${ymd[1]}` : undefined),
    });
  }
  return [...vistos.values()];
}

/**
 * Sobrecarregado, o gov.br derruba a conexão ou devolve "sucesso" com a página vazia.
 * Por isso alterna API e página, com pausa entre as tentativas, até vir algum documento.
 */
export async function lerPagina(p: string, ler = getText, esperas = ESPERAS_MS): Promise<Alerta[]> {
  let erro = '';
  for (const espera of esperas) {
    if (espera) await new Promise((r) => setTimeout(r, espera));
    for (const origem of [API, BASE]) {
      try {
        const itens = interpretarNfse(await ler(`${origem}/${p}`, 30_000), `${BASE}/${p}`);
        if (itens.length) return itens;
        erro ||= 'o site respondeu sem nenhum documento';
      } catch (e) {
        erro = (e as Error).message;
      }
    }
  }
  throw new Error(`${erro} (gov.br instável ou layout alterado)`);
}

/** NTs, schemas, anexos (leiautes/tabelas) e manuais de API da NFS-e nacional. */
export async function nfse(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const p of PAGINAS) {
    try {
      const itens = await lerPagina(p);
      registrar(`Portal NFS-e (${p})`, null);
      out.push(...itens.filter((a) => !out.some((x) => x.id === a.id)));
    } catch (e) {
      registrar(`Portal NFS-e (${p})`, (e as Error).message);
    }
  }
  return out;
}
