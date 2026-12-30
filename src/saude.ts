import { gravarJson, lerJson } from './arquivo.js';

const ARQUIVO = 'data/saude.json';
// Falhas seguidas até avisar o admin (portais do governo oscilam bastante).
const TOLERANCIA = 3;

const ultima = new Map<string, string | null>();

/** Cada fonte informa aqui se conseguiu ler (null) ou o que deu errado. */
export function registrar(fonte: string, erro: string | null) {
  if (erro) console.error(`[${fonte}]`, erro);
  ultima.set(fonte, erro);
}

/** Fontes que falharam na leitura mais recente. */
export const comProblema = () => [...ultima].filter(([, e]) => e).map(([f]) => f);

/** Conta as falhas seguidas e devolve o que avisar: fonte que parou ou que voltou. Chamar uma vez por checagem. */
export async function avaliarSaude(): Promise<string[]> {
  const falhas = await lerJson<Record<string, number>>(ARQUIVO, {});
  const avisos: string[] = [];
  for (const [fonte, erro] of ultima) {
    const antes = falhas[fonte] ?? 0;
    if (erro) {
      falhas[fonte] = antes + 1;
      if (antes + 1 === TOLERANCIA)
        avisos.push(`🔌 Não consigo ler **${fonte}** há ${TOLERANCIA} checagens: ${erro.slice(0, 200)}\nEnquanto isso, novidades de lá podem não ser avisadas.`);
    } else {
      if (antes >= TOLERANCIA) avisos.push(`✅ **${fonte}** voltou a funcionar.`);
      delete falhas[fonte];
    }
  }
  await gravarJson(ARQUIVO, falhas);
  return avisos;
}
