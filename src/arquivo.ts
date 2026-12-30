import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function lerJson<T>(arquivo: string, padrao: T): Promise<T> {
  try { return JSON.parse(await readFile(arquivo, 'utf8')) as T; } catch { return padrao; }
}

/** Grava em arquivo temporário e renomeia: se o processo cair no meio, o JSON antigo continua inteiro. */
export async function gravarJson(arquivo: string, dados: unknown) {
  await mkdir(dirname(arquivo), { recursive: true });
  await writeFile(`${arquivo}.tmp`, JSON.stringify(dados, null, 1));
  await rename(`${arquivo}.tmp`, arquivo);
}
