import { gravarJson, lerJson } from './arquivo.js';

const FILE = 'data/state.json';

interface State { vistos: string[] }

export const carregar = () => lerJson<State | null>(FILE, null);
export const salvar = (s: State) => gravarJson(FILE, { vistos: s.vistos.slice(-5000) });
