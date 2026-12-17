import { mkdir, readFile, writeFile } from 'node:fs/promises';

const FILE = 'data/config.json';

/** guildId -> channelId */
export type Canais = Record<string, string>;

/** Lê o JSON. Devolve null se o arquivo não existe ou está inválido (o admin é avisado). */
export async function carregarCanais(): Promise<Canais | null> {
  try {
    const j = JSON.parse(await readFile(FILE, 'utf8'));
    return j && typeof j.canais === 'object' ? (j.canais as Canais) : null;
  } catch {
    return null;
  }
}

export async function salvarCanais(canais: Canais) {
  await mkdir('data', { recursive: true });
  await writeFile(FILE, JSON.stringify({ canais }, null, 2));
}
