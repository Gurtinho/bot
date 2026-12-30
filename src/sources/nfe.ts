import { getText } from '../http.js';
import { registrar } from '../saude.js';
import { cortar } from '../texto.js';
import type { Alerta } from '../types.js';

// O portal nacional (nfe.fazenda.gov.br) tem cadeia de certificado incompleta; o portal SVRS
// publica os mesmos documentos com certificado válido.
const BASE = 'https://dfe-portal.svrs.rs.gov.br';
const SISTEMAS = [
  { path: 'Nfe', nome: 'NF-e' },
  { path: 'Nfce', nome: 'NFC-e' },
  { path: 'Cte', nome: 'CT-e' },
  { path: 'Mdfe', nome: 'MDF-e' },
];
// Schemas = mudança de XML; Tabelas = códigos usados pelas regras (ex.: classificação tributária).
const SECOES = ['Notas Técnicas', 'Informes Técnicos', 'Schemas', 'Tabelas'];

const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
export const limpar = (s: string) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export const ehRTC = (txt: string) => /RTC|IBS|CBS|Reforma Tribut|Imposto Seletivo/i.test(txt);

async function pagina(sis: (typeof SISTEMAS)[number], secoes = SECOES): Promise<Alerta[]> {
  const html = await getText(`${BASE}/${sis.path}/Documentos`);
  const out: Alerta[] = [];
  // Cada seção começa em <h1 class="artigo__titulo">Nome</h1>
  const partes = html.split(/<h1 class="artigo__titulo">/).slice(1);
  for (const parte of partes) {
    const secao = limpar(parte.slice(0, parte.indexOf('</h1>')));
    if (!secoes.includes(secao)) continue;
    for (const art of parte.split('<article class="conteudo-lista__item').slice(1)) {
      const data = /datetime="\s*([\d/]+)"/.exec(art)?.[1];
      const a = /download_arquivo_estatico\('(\w+)',\s*(\d+),\s*'([^']+)'\);">([\s\S]*?)<\/a>/.exec(art);
      if (!a) continue;
      const [, sistema, tipo, arquivoRaw, tituloHtml] = a;
      const arquivo = decode(arquivoRaw!);
      const titulo = limpar(tituloHtml!);
      const descricao = limpar(/<\/header>([\s\S]*?)<\/article>|<\/header>([\s\S]*)$/.exec(art)?.[0] ?? '');
      out.push({
        id: `dfe:${sis.path}:${secao}:${arquivo}`,
        fonte: ehRTC(`${titulo} ${descricao} ${arquivo}`) ? `${sis.nome} – Reforma Tributária (RTC)` : `${sis.nome} – ${secao}`,
        titulo,
        descricao: cortar(descricao, 500) || undefined,
        url: `${BASE}/${sistema}/DownloadArquivoEstatico/?sistema=${sistema}&tipoArquivo=${tipo}&nomeArquivo=${encodeURIComponent(arquivo)}`,
        pagina: `${BASE}/${sis.path}/Documentos`,
        data,
      });
    }
  }
  return out;
}

/** NTs e Informes de NF-e, NFC-e, CT-e e MDF-e (mesmo portal, mesmo layout). */
export async function notasTecnicas(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const sis of SISTEMAS) {
    const fonte = `Portal SVRS ${sis.nome}`;
    try {
      const itens = await pagina(sis);
      registrar(fonte, itens.length ? null : 'nenhum documento encontrado (o layout pode ter mudado)');
      out.push(...itens);
    } catch (e) {
      registrar(fonte, (e as Error).message);
    }
  }
  return out;
}

/** Manuais oficiais (MOC) para a base de consulta; não geram aviso. */
export async function manuais(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const sis of SISTEMAS.filter((s) => s.path !== 'Nfce')) {
    try { out.push(...(await pagina(sis, ['Manuais']))); } catch (e) { console.error(`[manuais ${sis.nome}]`, (e as Error).message); }
  }
  return out;
}
