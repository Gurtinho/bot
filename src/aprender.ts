import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gemini, iaAtiva, modeloGemini } from './ia.js';
import { commitAtual, repoAtivo, sincronizar, trechosRelevantes } from './repo.js';

/** Sugestões que aparecem no autocomplete do /aprender (o usuário também pode digitar qualquer tema). */
export const TEMAS = [
  'O que é IBS e CBS',
  'O que é Imposto Seletivo',
  'Classificação tributária (cClassTrib)',
  'CST do IBS e CBS',
  'Split payment',
  'Crédito presumido',
  'Pagamento antecipado',
  'Comitê Gestor do IBS',
  'Transição da reforma (2026 a 2033)',
  'Tributação monofásica',
  'Cashback e devolução de impostos',
  'Nota de débito e nota de crédito',
  'Simples Nacional na reforma',
  'Eventos fiscais da NF-e na reforma',
  'Substituição tributária na reforma',
  'Diferença entre ICMS/ISS/PIS/COFINS e IBS/CBS',
];

const CACHE = 'data/aprender.json';
const lerCache = async (): Promise<Record<string, string>> => {
  try { return JSON.parse(await readFile(CACHE, 'utf8')); } catch { return {}; }
};

export const aprenderAtivo = () => iaAtiva();

const PROMPT_TERMOS = (tema: string) => `Tema de estudo: "${tema}" (Reforma Tributária do Consumo no Brasil: IBS, CBS, Imposto Seletivo, notas fiscais eletrônicas).
Devolva SOMENTE um JSON {"termos": string[]} com até 8 termos para procurar no código-fonte de um ERP/emissor fiscal em português: tags/campos do XML da NF-e (ex.: cClassTrib, gIBSCBS), nomes de campos ou telas em português (ex.: "Classificação Tributária", "Crédito Presumido") e palavras-chave curtas. Mínimo 4 caracteres, sem repetir, sem frases longas.`;

const PROMPT_AULA = (tema: string, trechos: string) => `Você é um professor paciente. Está explicando, para quem trabalha com TESTE e SUPORTE de um ERP/emissor de notas fiscais e não domina tributação, o tema: "${tema}".

Responda em português do Brasil, em tom de conversa de trabalho, até 2200 caracteres, SEM mostrar código e sem blocos de código, nesta ordem:
**Em uma frase** — o que é.
**Como funciona** — de forma simples, com um exemplo curto com números se ajudar.
**No nosso sistema** — onde isso aparece: telas (arquivos em admin/view, pelo nome sem .js), rotinas e campos, com base APENAS nos dados abaixo. Se não houver nada, diga que não encontrei no código.
**Pra fixar** — uma dica ou um teste prático que a pessoa pode fazer no sistema.

Explique sempre no contexto da Reforma Tributária do Consumo (IBS, CBS e Imposto Seletivo, LC 214/2025), e não do ICMS/PIS/COFINS antigos, a menos que o tema peça a comparação.
Nunca conclua que o sistema "não tem" um recurso só porque um termo não apareceu: diga "não achei com esses termos" e que o time de desenvolvimento deve confirmar (o código pode usar outro nome, como "vinculação de pagamento" para split).

Regras sobre o conteúdo tributário: afirme só o que você tem segurança (EC 132/2023, LC 214/2025 e notas técnicas). Não invente alíquotas, datas, percentuais ou artigos de lei. Se algo for incerto ou depender da transição (2026 a 2033), diga isso e indique conferir na LC 214/2025 ou com a contabilidade. Cite arquivos do sistema entre crases, de forma curta.

DADOS DO CÓDIGO DO SISTEMA:
${trechos}`;

function jsonTermos(t: string): string[] {
  try { return (JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, '')).termos ?? []).map(String); } catch { return []; }
}

/** Explica um tema da reforma e mostra onde ele aparece no nosso sistema. */
export async function aprender(tema: string): Promise<string | null> {
  if (!aprenderAtivo()) return null;
  tema = tema.trim().slice(0, 200);

  let commit = 'sem-repo';
  let trechos = '(o código do sistema não está disponível)';
  if (repoAtivo()) {
    await sincronizar();
    commit = await commitAtual();
  }
  const chave = `${tema.toLowerCase()}@${commit}`;
  const cache = await lerCache();
  if (cache[chave]) return cache[chave]!;

  if (repoAtivo()) {
    const bruto = await gemini([{ text: PROMPT_TERMOS(tema) }], modeloGemini('curto'), {
      maxOutputTokens: 1000, responseMimeType: 'application/json',
    });
    const termos = [...new Set(jsonTermos(bruto ?? '').map((x) => x.trim()).filter((x) => x.length >= 4))].slice(0, 8);
    if (termos.length) {
      const r = await trechosRelevantes(termos, { maxTotal: 12_000, maxArquivo: 2_000, telas: 2, backend: 3, ignorarCaixa: true });
      trechos = `OCORRÊNCIAS DOS TERMOS: ${r.contagem}\n\n${r.blocos.join('\n') || '(nenhum trecho encontrado)'}`;
    }
  }

  const aula = await gemini([{ text: PROMPT_AULA(tema, trechos) }], modeloGemini('detalhado'), { maxOutputTokens: 6000 });
  if (!aula) return null;
  await mkdir('data', { recursive: true });
  await writeFile(CACHE, JSON.stringify({ ...cache, [chave]: aula }, null, 1));
  return aula;
}
