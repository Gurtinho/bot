import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { reservar } from './cota.js';
import { baixarFazenda } from './http.js';
import type { Alerta } from './types.js';

// Gemini (plano gratuito). Resumo rápido: modelo lite (~10-15s mesmo em PDF de 100 páginas);
// explicação detalhada (só sob clique): modelo maior. Troque com GEMINI_MODEL_RAPIDO / GEMINI_MODEL.
const MODELOS = {
  curto: process.env.GEMINI_MODEL_RAPIDO || 'gemini-3.5-flash-lite',
  detalhado: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
} as const;
const MAX_PDF_BYTES = 18 * 1024 * 1024; // limite do envio inline da API
const CACHE = 'data/resumos.json';

const BASE = `Você é um colega do time de produto fiscal (devs, testers e suporte de um software de emissão de notas) avisando as pessoas no Discord.
Escreva em português do Brasil, num tom natural e direto, como numa conversa de trabalho, sem formalidade de documento.
O documento anexo é uma publicação técnica de documentos fiscais (NF-e, NFC-e, NFS-e, CT-e ou MDF-e): nota técnica, informe ou manual, da Reforma Tributária (IBS, CBS, Imposto Seletivo) ou não.
Quem lê não é contador: troque o jargão tributário por palavras simples ou explique o termo em poucas palavras.
Use apenas o que está no documento. Se algo não constar, não invente nem comente. Datas sempre no formato dd/mm/aaaa.`;

const PROMPTS = {
  curto: `${BASE}

Faça um aviso curtíssimo para ler em 5 segundos: no máximo 4 linhas e 400 caracteres no total, sem saudação, sem títulos, sem bullets, sem códigos de rejeição nem listas de campos.
Linha 1: o que muda, numa frase.
Linha 2: para que serve, em linguagem simples (o efeito na prática para quem emite a nota).
Linha 3: prazos (teste/homologação e produção), se houver.
Linha 4: quem precisa agir e o quê, em poucas palavras.`,
  detalhado: `${BASE}

Explique este documento com mais detalhe para o time, ainda em tom de conversa, em até 2500 caracteres, nesta ordem (omita o que o documento não trouxer):
**Em português claro** — o que é isso e por que existe, para quem não entende de tributo.
**O que mudou** — os pontos principais.
**O que muda no sistema** — grupos/campos do leiaute, regras de validação e códigos de rejeição, eventos novos (com os códigos).
**Prazos** — datas de testes e de produção, por etapa.
**O que cada área faz** — uma linha para dev, uma para tester, uma para suporte.`,
} as const;

export type Modo = keyof typeof PROMPTS;

export const iaAtiva = () => Boolean(process.env.GEMINI_TOKEN);

export const ehPdf = (a: Alerta) => !!a.url && (a.pdf === true || decodeURIComponent(a.url).toLowerCase().endsWith('.pdf'));

async function lerCache(): Promise<Record<string, string>> {
  try { return JSON.parse(await readFile(CACHE, 'utf8')); } catch { return {}; }
}

export const modeloGemini = (modo: Modo) => MODELOS[modo];

/** Baixa o PDF de um alerta em base64. Devolve null se passar do limite do envio inline. */
export async function baixarPdf(a: Alerta): Promise<string | null> {
  let pdf: Buffer;
  if (new URL(a.url!).hostname.endsWith('.fazenda.gov.br')) pdf = await baixarFazenda(a.url!);
  else {
    // No gov.br o link .pdf abre uma página de visualização; o arquivo fica em /@@download/file.
    const url = new URL(a.url!).hostname === 'www.gov.br' ? `${a.url}/@@download/file` : a.url!;
    const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`PDF ${r.status}`);
    pdf = Buffer.from(await r.arrayBuffer());
  }
  if (!pdf.subarray(0, 1024).includes('%PDF')) throw new Error('o portal não devolveu um PDF');
  return pdf.length > MAX_PDF_BYTES ? null : pdf.toString('base64');
}

export type Parte = { text: string } | { inline_data: { mime_type: string; data: string } };

/** Chamada ao Gemini com retry (o plano grátis responde 503/429 em picos de demanda). */
export async function gemini(
  partes: Parte[],
  modelo: string,
  cfg: Record<string, unknown> = {},
): Promise<string | null> {
  const body = JSON.stringify({ contents: [{ parts: partes }], generationConfig: { temperature: 0.2, ...cfg } });
  let resp: Response;
  for (let t = 1; ; t++) {
    await reservar(); // conta o pedido na cota local (pode esperar a janela de 1 min ou recusar se o dia acabou)
    resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': process.env.GEMINI_TOKEN!, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(300_000),
    });
    if (resp.ok || ![429, 500, 503].includes(resp.status) || t === 4) break;
    await new Promise((r) => setTimeout(r, t * 15_000));
  }
  if (!resp.ok) throw new Error(`Gemini ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const j = (await resp.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim() || null;
}

/** Resume o PDF de um alerta com Gemini. Devolve null se não der (sem chave, PDF grande, bloqueio). */
export async function resumir(a: Alerta, modo: Modo = 'curto'): Promise<string | null> {
  if (!iaAtiva() || !ehPdf(a)) return null;
  const cache = await lerCache();
  const chave = `${modo}:${a.id}`;
  if (cache[chave]) return cache[chave]!;

  const pdf = await baixarPdf(a);
  if (!pdf) return null;
  const texto = await gemini(
    [{ inline_data: { mime_type: 'application/pdf', data: pdf } }, { text: PROMPTS[modo] }],
    MODELOS[modo],
    { maxOutputTokens: modo === 'curto' ? 4000 : 8000 },
  );
  if (!texto) return null;

  await mkdir('data', { recursive: true });
  await writeFile(CACHE, JSON.stringify({ ...cache, [chave]: texto }, null, 1));
  return texto;
}
