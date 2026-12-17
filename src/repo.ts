import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DIR = 'data/repo';
const SYNC_MIN = 30;
let ultimaSync = 0;

export const repoAtivo = () => Boolean(process.env.GITHUB_TOKEN && process.env.REPOSITORIO);

// O token vai por cabeçalho (nunca na URL), para não ficar gravado em .git/config.
const auth = () => [
  '-c',
  `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${process.env.GITHUB_TOKEN}`).toString('base64')}`,
];

const git = (args: string[], cwd?: string) =>
  run('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });

/** Mantém uma cópia rasa (só a última versão) do repositório, atualizada a cada 30 min. */
export async function sincronizar(force = false) {
  if (!repoAtivo()) throw new Error('GITHUB_TOKEN/REPOSITORIO não configurados');
  if (!force && Date.now() - ultimaSync < SYNC_MIN * 60_000 && existsSync(DIR)) return;
  if (!existsSync(DIR)) {
    await git([...auth(), 'clone', '--depth', '1', '--single-branch', `https://github.com/${process.env.REPOSITORIO}.git`, DIR]);
  } else {
    await git([...auth(), 'fetch', '--depth', '1', 'origin'], DIR);
    await git(['reset', '--hard', 'FETCH_HEAD'], DIR);
  }
  ultimaSync = Date.now();
}

export interface Hit { arquivo: string; linha: number; texto: string }

// Código próprio do sistema: telas (admin/view) e backend (src). Fora: libs de terceiros.
const ESCOPO = ['--', 'src', 'admin', ':!src/Libs/FPDF', ':!src/Libs/nfephp', ':!*.min.js'];

/** Busca literal (case-sensitive) no código. */
export async function buscar(termo: string, max = 60, ignorarCaixa = false): Promise<Hit[]> {
  try {
    const { stdout } = await git(['grep', '-n', '-I', '-F', ...(ignorarCaixa ? ['-i'] : []), '-e', termo, ...ESCOPO], DIR);
    return stdout
      .split('\n')
      .filter(Boolean)
      .slice(0, max)
      .map((l) => {
        const m = /^(.*?):(\d+):(.*)$/.exec(l)!;
        return { arquivo: m[1]!, linha: Number(m[2]), texto: m[3]!.trim() };
      });
  } catch (e: any) {
    if (e.code === 1) return []; // git grep: sem resultados
    throw e;
  }
}

/** Arquivos cujos comentários citam a NT (ex.: "NT 2025.002"), sinal de que ela foi implementada. */
export async function arquivosQueCitamNT(numero: string): Promise<string[]> {
  const [ano, n] = numero.split('.');
  try {
    const { stdout } = await git(['grep', '-I', '-l', '-E', `NT[ _.-]?${ano}[._-]${n}`, ...ESCOPO], DIR);
    return stdout.split('\n').filter(Boolean);
  } catch (e: any) {
    if (e.code === 1) return [];
    throw e;
  }
}

/** Trecho do arquivo ao redor de uma linha. */
export async function trecho(arquivo: string, linha: number, contexto = 3): Promise<string> {
  const linhas = (await readFile(`${DIR}/${arquivo}`, 'utf8')).split('\n');
  return linhas
    .slice(Math.max(0, linha - 1 - contexto), linha + contexto)
    .map((l) => l.slice(0, 220))
    .join('\n');
}

export interface Trechos { blocos: string[]; contagem: string }

/**
 * Procura os termos no código e devolve os trechos dos arquivos mais relevantes (mais termos distintos),
 * misturando telas (admin/) e backend, dentro de um teto de caracteres.
 */
export async function trechosRelevantes(
  termos: string[],
  o: { maxTotal: number; maxArquivo: number; telas: number; backend: number; ignorarCaixa?: boolean },
): Promise<Trechos> {
  const hitsPorTermo = new Map<string, Hit[]>();
  await Promise.all(termos.map(async (k) => hitsPorTermo.set(k, await buscar(k, 60, o.ignorarCaixa))));

  const porArquivo = new Map<string, Map<string, Hit>>();
  for (const [k, hits] of hitsPorTermo) {
    if (hits.length >= 60) continue; // termo genérico demais
    for (const h of hits) {
      const m = porArquivo.get(h.arquivo) ?? new Map<string, Hit>();
      if (!m.has(k)) m.set(k, h);
      porArquivo.set(h.arquivo, m);
    }
  }
  const ranking = [...porArquivo].sort((x, y) => y[1].size - x[1].size);
  const escolhidos = [
    ...ranking.filter(([f]) => f.startsWith('admin/')).slice(0, o.telas),
    ...ranking.filter(([f]) => !f.startsWith('admin/')).slice(0, o.backend),
  ];

  let total = 0;
  const blocos: string[] = [];
  for (const [arq, m] of escolhidos) {
    let doArquivo = '';
    for (const h of [...m.values()].sort((p, q) => p.linha - q.linha).slice(0, 4)) {
      const tr = await trecho(arq, h.linha, 3);
      if (doArquivo.length + tr.length > o.maxArquivo) break;
      doArquivo += `...linha ${h.linha}\n${tr}\n`;
    }
    if (!doArquivo || total + doArquivo.length > o.maxTotal) continue;
    total += doArquivo.length;
    blocos.push(`### ${arq} (termos: ${[...m.keys()].join(', ')})\n${doArquivo}`);
  }
  const contagem = [...hitsPorTermo].map(([k, h]) => `${k}: ${h.length >= 60 ? '60+' : h.length}`).join('; ');
  return { blocos, contagem };
}

export async function commitAtual(): Promise<string> {
  return (await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: DIR })).stdout.trim();
}
