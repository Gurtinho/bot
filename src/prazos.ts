import { gravarJson, lerJson } from './arquivo.js';
import { enfileirar } from './fila.js';
import { baixarPdf, ehPdf, gemini, iaAtiva, modeloGemini } from './ia.js';
import { familia, juntar, numeroNT } from './monitor.js';
import type { Alerta } from './types.js';

const DOCS = 'data/prazos.json';
const LEMBRETES = 'data/lembretes.json';
const MARCOS = [30, 15, 7, 1]; // dias antes
const HORA_LEMBRETE = 9; // Brasília
const IDADE_MAX_DIAS = 365; // notas mais velhas que isso já estão valendo
const POR_CICLO = 10; // leituras de IA por checagem, para não gastar a cota de uma vez
const MAX_TENTATIVAS = 3;

export interface Prazo { data: string; fase: 'homologação' | 'produção' | 'outro'; oque: string; conferir?: boolean }
interface Doc {
  id: string; versao: string; titulo: string; nota: string; url?: string;
  prazos: Prazo[]; tentativas?: number;
}
type Docs = Record<string, Doc>;

const dia = (br: string) => { const [d, m, a] = br.split('/').map(Number); return Date.UTC(a!, m! - 1, d!) / 86_400_000; };
const hojeBR = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' });
const horaBR = () => Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23' }));

/** Número e versão da nota, sem depender do portal. Versões da mesma nota têm a mesma chave. */
export function identificar(a: Alerta): { chave: string; versao: string } | null {
  if (!ehPdf(a)) return null;
  // Sem versão no título, tenta o nome do arquivo (ex.: IT_2023.003v1.04). Os portais às vezes escrevem "1.4" para 1.40.
  const bruta = (/\bv(?:ers[aã]o)?[\s._]*(\d+(?:\.\d+)+)/i.exec(a.titulo.replace(/_/g, ' ')) ?? /v[\s._]*(\d+\.\d+)/i.exec(a.id))?.[1] ?? '1.00';
  const versao = bruta.replace(/^(\d+\.\d)(?=\.|$)/, '$10');
  if (a.id.startsWith('nfse:')) {
    const n = /nota t[eé]cnica\D*?(\d{3})\b/i.exec(a.titulo)?.[1];
    return n ? { chave: `nfse:${n}`, versao } : null;
  }
  const it = /(?:informe t[eé]cnico|^IT\b)\D{0,12}(20\d\d\.\d{3})/i.exec(a.titulo)?.[1];
  if (it) return { chave: `it:${it}`, versao }; // o mesmo informe sai em todos os portais
  const nt = numeroNT(a);
  return nt ? { chave: `${familia(a)}:${nt}`, versao } : null;
}

export function versaoMaior(a: string, b: string): boolean {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Só a versão mais nova de cada nota publicada no último ano (as da NFS-e às vezes não trazem data). */
export function candidatos(todos: Alerta[], idadeMax = IDADE_MAX_DIAS): { a: Alerta; chave: string; versao: string }[] {
  const hoje = dia(hojeBR());
  const m = new Map<string, { a: Alerta; chave: string; versao: string }>();
  for (const a of juntar(todos)) {
    const i = identificar(a);
    if (!i) continue;
    if (a.data ? hoje - dia(a.data) > idadeMax : !a.id.startsWith('nfse:')) continue;
    const atual = m.get(i.chave);
    if (!atual || versaoMaior(i.versao, atual.versao)) m.set(i.chave, { a, ...i });
  }
  return [...m.values()];
}

const PROMPT = `Você lê uma publicação técnica fiscal brasileira (nota técnica ou informe) anexa e extrai os PRAZOS que ela define.
Devolva SOMENTE um JSON: {"prazos": [{"data": "dd/mm/aaaa", "fase": "homologação" | "produção" | "outro", "oque": string, "trecho": string}]}.
- "fase": "homologação" para ambiente de teste, "produção" para quando passa a valer de verdade, "outro" para o resto (ex.: desativação de versão).
- "oque": o que acontece nessa data, em até 80 caracteres, em linguagem simples, sem repetir a data nem a fase.
- "trecho": cópia literal do pedaço do documento onde a data aparece, até 200 caracteres.
Regras: percorra o documento inteiro. Comece pela tabela de histórico de alterações/controle de versões: ela costuma ter uma coluna de implantação em homologação e outra em produção. Inclua as datas de TODAS as linhas dela, de todas as versões, dizendo em "oque" o que aquela linha muda (e a versão). Depois procure prazos no texto corrido.
Use só datas com dia, mês e ano escritos no documento. Ignore datas de publicação, de leis citadas e de exemplos (XML, telas, cálculos). Se o documento diz que um prazo foi adiado, use só a data nova. Nunca calcule nem deduza uma data. Junte itens com mesma data e fase num só. Sem prazos, devolva {"prazos": []}.`;

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Valida o JSON da IA. Data que não aparece no trecho copiado do documento fica marcada para conferir. */
export function interpretarPrazos(texto: string): Prazo[] | null {
  let lista: unknown;
  try { lista = JSON.parse(texto.replace(/^```(?:json)?\s*|\s*```$/g, '')).prazos; } catch { return null; }
  if (!Array.isArray(lista)) return null;
  const out = new Map<string, Prazo>();
  for (const p of lista) {
    const m = /^(\d{2})\/(\d{2})\/(20\d{2})$/.exec(String(p?.data ?? ''));
    if (!m) continue;
    const [data, d, mes, ano] = m as unknown as [string, string, string, string];
    const dt = new Date(Date.UTC(+ano, +mes - 1, +d));
    if (dt.getUTCDate() !== +d || dt.getUTCMonth() !== +mes - 1) continue;
    const fase = p.fase === 'homologação' || p.fase === 'produção' ? p.fase : 'outro';
    const noTrecho = new RegExp(`\\b0?${+d}\\s*[/.-]\\s*0?${+mes}\\s*[/.-]\\s*(${ano}|${ano.slice(2)})\\b|\\b0?${+d}[ºo°]?\\s+de\\s+${MESES[+mes - 1]}\\s+de\\s+${ano}`, 'i');
    const k = `${data}|${fase}`;
    if (!out.has(k)) out.set(k, { data, fase, oque: String(p.oque ?? '').slice(0, 100), ...(noTrecho.test(String(p.trecho ?? '')) ? {} : { conferir: true }) });
  }
  return [...out.values()].sort((x, y) => dia(x.data) - dia(y.data));
}

export async function lerPrazos(a: Alerta): Promise<Prazo[] | null> {
  const pdf = await baixarPdf(a);
  if (!pdf) return null;
  const r = await gemini([{ inline_data: { mime_type: 'application/pdf', data: pdf } }, { text: PROMPT }], modeloGemini('curto'), {
    maxOutputTokens: 6000, responseMimeType: 'application/json', temperature: 0,
  });
  return r ? interpretarPrazos(r) : null;
}

let lendo = false;
/** Lê os prazos das notas novas (ou com versão nova), aos poucos. Roda em segundo plano. */
export async function atualizarPrazos(todos: Alerta[]) {
  if (!iaAtiva() || lendo) return;
  lendo = true;
  try {
    const docs = await lerJson<Docs>(DOCS, {});
    let n = 0;
    for (const { a, chave, versao } of candidatos(todos)) {
      const atual = docs[chave];
      const mesma = atual && !versaoMaior(versao, atual.versao);
      if (mesma && (atual.tentativas ?? 0) === 0) continue;
      if (mesma && atual.tentativas! >= MAX_TENTATIVAS) continue;
      if (n++ >= POR_CICLO) break;
      let prazos: Prazo[] | null = null;
      try { prazos = await lerPrazos(a); } catch (e) {
        const erro = (e as Error).message;
        console.error('[prazos]', a.titulo, erro);
        if (erro === 'COTA_DIA' || /Gemini (429|5\d\d)/.test(erro)) break; // problema da IA, não do documento
        if (/fetch failed|timeout|aborted|ECONN|ENOTFOUND|^(PDF )?5\d\d/i.test(erro)) continue; // rede ou portal oscilando: tenta na próxima
      }
      docs[chave] = {
        id: a.id, versao, titulo: a.titulo, nota: a.fonte.split(' – ')[0]!, url: a.url,
        // Falhou ao ler a versão nova: mantém os prazos da anterior até conseguir.
        prazos: prazos ?? atual?.prazos ?? [],
        ...(prazos ? {} : { tentativas: (mesma ? atual.tentativas! : 0) + 1 }),
      };
      await gravarJson(DOCS, docs);
    }
  } finally {
    lendo = false;
  }
}

export interface Proximo extends Prazo { chave: string; doc: Doc; dias: number }

/** Prazos de hoje em diante, do mais perto para o mais longe. */
export async function proximos(nota?: string): Promise<Proximo[]> {
  const docs = await lerJson<Docs>(DOCS, {});
  const hoje = dia(hojeBR());
  return Object.entries(docs)
    .filter(([, d]) => !nota || d.nota.split(', ').includes(nota))
    .flatMap(([chave, doc]) => doc.prazos.map((p) => ({ ...p, chave, doc, dias: dia(p.data) - hoje })))
    .filter((p) => p.dias >= 0)
    .sort((x, y) => x.dias - y.dias);
}

/** Quantas notas ainda não foram lidas, para o /prazos não parecer completo quando não está. */
export async function semLeitura(todos: Alerta[]): Promise<number> {
  const docs = await lerJson<Docs>(DOCS, {});
  return candidatos(todos).filter(({ chave, versao }) => !docs[chave] || docs[chave]!.tentativas || versaoMaior(versao, docs[chave]!.versao)).length;
}

const ICONE = { produção: '🔴', homologação: '🧪', outro: '📅' } as const;
const quando = (d: number) => (d === 0 ? 'HOJE' : d === 1 ? 'amanhã' : `em ${d} dias`);

export function linhaPrazo(p: Proximo): string {
  const titulo = p.doc.titulo.slice(0, 90).replace(/[[\]]/g, '');
  const nome = p.doc.url && p.doc.url.length < 400 ? `[${titulo}](${p.doc.url})` : titulo;
  return `${ICONE[p.fase]} **${p.data}** (${quando(p.dias)}) · ${p.fase === 'outro' ? '' : `**${p.fase}** · `}${p.doc.nota}\n${nome}${p.oque ? ` — ${p.oque}` : ''}${p.conferir ? ' ⚠️ _confira a data no PDF_' : ''}`;
}

/** Junta linhas inteiras até o limite, dizendo quantas ficaram de fora. */
export function montarLista(ps: Proximo[], max = 3800): string {
  const linhas: string[] = [];
  let total = 0;
  for (const p of ps) {
    const l = linhaPrazo(p);
    if (total + l.length + 2 > max) break;
    linhas.push(l);
    total += l.length + 2;
  }
  const resto = ps.length - linhas.length;
  return linhas.join('\n\n') + (resto > 0 ? `\n\n…e mais ${resto}.` : '');
}

/** Uma vez por dia, a partir das 9h: um único aviso com tudo que cruzou 30, 15, 7 ou 1 dia. */
export async function lembrar(): Promise<number> {
  const hoje = hojeBR();
  const est = await lerJson<{ dia?: string; avisados: string[] }>(LEMBRETES, { avisados: [] });
  if (est.dia === hoje || horaBR() < HORA_LEMBRETE) return 0;
  const ja = new Set(est.avisados);
  const vencendo: Proximo[] = [];
  for (const p of await proximos()) {
    const base = `${p.chave}|${p.fase}|${p.data}|`;
    const marcos = MARCOS.filter((m) => p.dias <= m);
    if (!marcos.length || ja.has(base + marcos.at(-1))) continue;
    marcos.forEach((m) => ja.add(base + m)); // descobriu com 5 dias: avisa uma vez, não 30+15+7
    vencendo.push(p);
  }
  if (vencendo.length)
    await enfileirar([{ id: `prazo:${hoje}`, fonte: 'Prazos', titulo: '⏰ Prazos chegando', descricao: montarLista(vencendo), data: hoje }]);
  await gravarJson(LEMBRETES, { dia: hoje, avisados: [...ja].slice(-3000) });
  return vencendo.length;
}
