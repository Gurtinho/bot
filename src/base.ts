import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { extractText, getDocumentProxy } from 'unpdf';
import { gravarJson, lerJson } from './arquivo.js';
import { baixarPdf, ehPdf } from './ia.js';
import { candidatos } from './prazos.js';
import { manuais } from './sources/nfe.js';
import type { Alerta } from './types.js';

// Texto das notas técnicas e dos manuais oficiais (MOC), extraído aqui mesmo, sem gastar cota de IA.
const DIR = 'data/base';
const INDICE = `${DIR}/indice.json`;
const IDADE_MAX_DIAS = 5 * 365; // regras antigas continuam valendo
const MAX_TENTATIVAS = 3;
const MANUAIS_CADA_MS = 24 * 60 * 60_000;

export interface Meta { chave: string; titulo: string; nota: string; url: string; data?: string; tentativas?: number }
export interface Documento extends Meta { cod: string; paginas: string[] }
type Indice = Record<string, Meta>;

const memoria = new Map<string, Documento>();
let listaManuais: { em: number; itens: Alerta[] } = { em: 0, itens: [] };
let faltando = -1; // -1 = ainda não conferido
let montando = false;

export const faltamNaBase = () => faltando;

const alvo = async (todos: Alerta[]) => {
  if (Date.now() - listaManuais.em > MANUAIS_CADA_MS) {
    const itens = await manuais();
    if (itens.length) listaManuais = { em: Date.now(), itens };
  }
  return [
    ...listaManuais.itens.filter(ehPdf).map((a) => ({ a, chave: `man:${a.id}`, versao: '' })),
    ...candidatos(todos, IDADE_MAX_DIAS),
  ].map((x) => ({ ...x, cod: createHash('sha1').update(`${x.chave}:${x.versao}`).digest('hex').slice(0, 12) }));
};

/** Baixa e extrai o que falta, um por vez, em segundo plano. Versão nova substitui a anterior. */
export async function atualizarBase(todos: Alerta[]) {
  if (montando) return;
  montando = true;
  try {
    const indice = await lerJson<Indice>(INDICE, {});
    const lista = await alvo(todos);
    const faltam = lista.filter(({ cod }) => !indice[cod] || (indice[cod]!.tentativas ?? MAX_TENTATIVAS) < MAX_TENTATIVAS);
    faltando = faltam.length;
    for (const { a, chave, cod } of faltam) {
      const meta: Meta = { chave, titulo: a.titulo, nota: a.fonte.split(' – ')[0]!, url: a.url!, data: a.data };
      try {
        const b64 = await baixarPdf(a);
        if (!b64) throw new Error('PDF grande demais');
        const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(b64, 'base64')), { verbosity: 0 });
        const { text } = await extractText(pdf, { mergePages: false });
        await pdf.loadingTask.destroy();
        if (text.join('').trim().length < 200) throw new Error('PDF sem texto (imagem?)');
        await gravarJson(`${DIR}/${cod}.json`, text);
        for (const [velho, m] of Object.entries(indice))
          if (m.chave === chave && velho !== cod) {
            delete indice[velho];
            memoria.delete(velho);
            await rm(`${DIR}/${velho}.json`, { force: true });
          }
        indice[cod] = meta;
        faltando--;
      } catch (e) {
        console.error('[base]', a.titulo, (e as Error).message);
        indice[cod] = { ...meta, tentativas: (indice[cod]?.tentativas ?? 0) + 1 };
      }
      await gravarJson(INDICE, indice);
    }
  } finally {
    montando = false;
  }
}

export async function documentos(): Promise<Documento[]> {
  const out: Documento[] = [];
  for (const [cod, m] of Object.entries(await lerJson<Indice>(INDICE, {}))) {
    if (m.tentativas) continue;
    let d = memoria.get(cod);
    if (!d) {
      try { d = { ...m, cod, paginas: JSON.parse(await readFile(`${DIR}/${cod}.json`, 'utf8')) }; } catch { continue; }
      memoria.set(cod, d!);
    }
    out.push(d!);
  }
  return out;
}

export const dataMs = (d?: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(d ?? ''); return m ? Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!) : 0; };
/** Informe vale para todas as notas em que foi publicado. */
export const serve = (d: Meta, nota?: string) => !nota || d.nota.split(', ').includes(nota) || (nota === 'NFC-e' && d.nota.includes('NF-e'));
/** Link da página exata do PDF (o visualizador do navegador entende #page). */
export const linkPagina = (d: Meta, p: number) => `[${d.titulo.slice(0, 80).replace(/[[\]]/g, '')}, p. ${p}](${d.url}#page=${p})`;
