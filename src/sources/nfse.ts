import { getText } from '../http.js';
import { registrar } from '../saude.js';
import type { Alerta } from '../types.js';
import { ehRTC, limpar } from './nfe.js';

const BASE = 'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica';
const PAGINAS = ['rtc', 'documentacao-atual'];

/** A página entrega o conteúdo como JSON escapado (\u003Ca href=...). */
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

/** NTs, schemas, anexos (leiautes/tabelas) e manuais de API da NFS-e nacional. */
export async function nfse(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const p of PAGINAS) {
    const url = `${BASE}/${p}`;
    try {
      const itens = interpretarNfse(await getText(url), url);
      registrar(`Portal NFS-e (${p})`, itens.length ? null : 'nenhum documento encontrado (o layout pode ter mudado)');
      out.push(...itens.filter((a) => !out.some((x) => x.id === a.id)));
    } catch (e) {
      registrar(`Portal NFS-e (${p})`, (e as Error).message);
    }
  }
  return out;
}
