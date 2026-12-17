import { mkdir, readFile, writeFile } from 'node:fs/promises';

const FILE = 'data/state.json';

interface State { vistos: string[] }

export async function carregar(): Promise<State | null> {
  try { return JSON.parse(await readFile(FILE, 'utf8')) as State; } catch { return null; }
}

export async function salvar(s: State) {
  await mkdir('data', { recursive: true });
  await writeFile(FILE, JSON.stringify({ vistos: s.vistos.slice(-2000) }, null, 1));
}
