import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { baixarPdf, ehPdf, gemini, iaAtiva, modeloGemini } from './ia.js';
import { arquivosQueCitamNT, commitAtual, repoAtivo, sincronizar, trechosRelevantes } from './repo.js';
import type { Alerta } from './types.js';

const CACHE = 'data/impacto.json';
const MAX_TERMOS = 25;
const MAX_CHARS_TOTAL = 26_000; // teto do código enviado ao Gemini por análise
const MAX_CHARS_ARQUIVO = 2_500;

export const impactoAtivo = () => iaAtiva() && repoAtivo();

const PROMPT_TERMOS = `Você lê uma nota técnica fiscal brasileira (Reforma Tributária do Consumo) anexa.
Devolva SOMENTE um JSON: {"resumo": string, "termos": string[]}.
- "resumo": em até 500 caracteres, o que a nota muda, em português.
- "termos": até ${MAX_TERMOS} identificadores técnicos EXATOS como aparecem no documento, para procurar no código-fonte de um sistema: tags/grupos/campos do XML (ex.: gIBSCBS, cClassTrib), códigos de evento (tpEvento, ex.: 211122) e nomes de eventos. Sem palavras comuns, sem frases, no mínimo 4 caracteres, sem repetir. Priorize o que é NOVO nesta nota.`;

const PROMPT_RELATORIO = (titulo: string, resumo: string) => `Você é um analista de produto explicando, para o pessoal de TESTE e SUPORTE (que não programa), como a nota técnica abaixo impacta o sistema da empresa.
Nota: ${titulo}
Resumo da nota: ${resumo}

Abaixo estão: (1) os termos da nota e quantas vezes cada um aparece no código do sistema; (2) quais arquivos já citam esta nota em comentários; (3) trechos do código onde os termos aparecem. Os arquivos em admin/view são as TELAS (o nome da tela é o nome do arquivo sem .js); os arquivos em src/Controllers são as rotinas do servidor (emissão, eventos...); src/Daos/Models guardam os dados.

Escreva em português do Brasil, tom direto de conversa de trabalho, SEM saudação e sem introdução (comece direto pela primeira seção), até 2500 caracteres, SEM mostrar código e sem blocos de código. Use estas seções (omita a que não tiver conteúdo):
**Já existe** — o que o sistema já faz sobre isso, e em qual tela/rotina.
**Parcial ou não encontrado** — o que a nota pede e não achei (ou achei só em parte).
**Onde mexer** — telas (arquivos em admin/view, pelo nome) e rotinas afetadas, e os campos envolvidos com o que significam. Se nenhum trecho de tela (admin/view) foi encontrado, diga isso: a ligação com a tela precisa ser confirmada pelo time de desenvolvimento.
**Como testar** — 2 a 4 passos simples, do ponto de vista de quem usa a tela.
Regras: baseie-se SÓ nos dados abaixo; se um termo tem 0 ocorrências, diga que não foi encontrado, sem afirmar que o sistema "não suporta". Cite arquivos entre crases, de forma curta. Termine com uma linha: "_Busca automática no código; 'não encontrei' não garante que não exista._"`;

type Cache = Record<string, string>;
const lerCache = async (): Promise<Cache> => {
  try { return JSON.parse(await readFile(CACHE, 'utf8')); } catch { return {}; }
};


function jsonDe(texto: string): { resumo?: string; termos?: string[] } {
  try { return JSON.parse(texto.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return {}; }
}

/** Análise de impacto: termos da NT -> busca no código -> relatório em linguagem de negócio. */
export async function analisarImpacto(a: Alerta): Promise<string | null> {
  if (!impactoAtivo() || !ehPdf(a)) return null;
  await sincronizar();
  const commit = await commitAtual();
  const chave = `${a.id}@${commit}`;
  const cache = await lerCache();
  if (cache[chave]) return cache[chave]!;

  // 1) A IA lê a NT e extrai o resumo e os termos técnicos.
  const pdf = await baixarPdf(a);
  if (!pdf) return null;
  const bruto = await gemini(
    [{ inline_data: { mime_type: 'application/pdf', data: pdf } }, { text: PROMPT_TERMOS }],
    modeloGemini('curto'),
    { maxOutputTokens: 4000, responseMimeType: 'application/json' },
  );
  const { resumo = '', termos: t = [] } = jsonDe(bruto ?? '');
  const termos = [...new Set(t.map((x) => String(x).trim()).filter((x) => x.length >= 4))].slice(0, MAX_TERMOS);
  if (!termos.length) return null;

  // 2) Procura cada termo no código (git grep, local e rápido) e separa os trechos mais relevantes.
  const { blocos, contagem } = await trechosRelevantes(termos, {
    maxTotal: MAX_CHARS_TOTAL, maxArquivo: MAX_CHARS_ARQUIVO, telas: 4, backend: 6,
  });
  const numeroNT = /(\d{4})\.(\d{3})/.exec(a.titulo)?.[0];
  const citam = numeroNT ? await arquivosQueCitamNT(numeroNT) : [];

  const entrada = [
    `TERMOS E OCORRÊNCIAS NO CÓDIGO: ${contagem}`,
    `ARQUIVOS QUE CITAM A NT ${numeroNT ?? '?'} EM COMENTÁRIOS: ${citam.length ? citam.slice(0, 12).join(', ') : 'nenhum'}`,
    `TRECHOS:\n${blocos.join('\n') || '(nenhum trecho encontrado)'}`,
  ].join('\n\n');

  // 4) A IA escreve o relatório para quem não programa.
  const relatorio = await gemini(
    [{ text: `${PROMPT_RELATORIO(a.titulo, resumo)}\n\n${entrada}` }],
    modeloGemini('detalhado'),
    { maxOutputTokens: 8000 },
  );
  if (!relatorio) return null;

  await mkdir('data', { recursive: true });
  await writeFile(CACHE, JSON.stringify({ ...cache, [chave]: relatorio }, null, 1));
  return relatorio;
}
