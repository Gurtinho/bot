import { baixarFazenda } from '../http.js';
import { registrar } from '../saude.js';
import { cortar } from '../texto.js';
import type { Alerta } from '../types.js';
import { ehRTC, limpar } from './nfe.js';

// Listas de NTs dos portais nacionais: saem antes (e mais completas) que no portal SVRS.
const LISTAS = [
  { nome: 'NF-e', url: 'https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=04BIflQt1aY=' },
  { nome: 'CT-e', url: 'https://www.cte.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=Y0nErnoZpsg=' },
];

export function interpretarLista(html: string, nome: string, lista: string): Alerta[] {
  const re = /<a\b[^>]*href="([^"]*exibirArquivo\.aspx[^"]*)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b|<\/p>|$)/g;
  return [...html.matchAll(re)].flatMap(([, href, tituloHtml, resto]) => {
    const bruto = limpar(tituloHtml!);
    if (!/nota t[eé]cnica|^NT/i.test(bruto)) return [];
    if (/\b(BP-?e|GTV-?e)\b/i.test(bruto)) return []; // o portal do CT-e mistura bilhete de passagem e GTV
    const data = /(\d{2}\/\d{2}\/\d{4})/.exec(bruto)?.[1];
    const titulo = bruto.replace(/\s*[-–]?\s*Publicad[ao].*$/i, '').trim();
    const descricao = limpar(resto!);
    const nota = /MDF-?e/i.test(titulo) ? 'MDF-e' : nome; // o portal do CT-e também lista NTs do MDF-e
    const url = new URL(href!.replace(/&#x[DA];/gi, '').trim(), lista).href;
    return [{
      id: `nac:${nome}:${bruto}`,
      fonte: ehRTC(`${titulo} ${descricao}`) ? `${nota} – Reforma Tributária (RTC)` : `${nota} – Notas Técnicas`,
      titulo,
      descricao: cortar(descricao, 500) || undefined,
      url,
      pagina: lista,
      data,
      pdf: true,
    }];
  });
}

export async function notasNacionais(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const { nome, url } of LISTAS) {
    try {
      const itens = interpretarLista((await baixarFazenda(url)).toString('utf8'), nome, url);
      registrar(`Portal nacional ${nome}`, itens.length ? null : 'nenhuma NT encontrada (o layout pode ter mudado)');
      out.push(...itens);
    } catch (e) {
      registrar(`Portal nacional ${nome}`, (e as Error).message);
    }
  }
  return out;
}
