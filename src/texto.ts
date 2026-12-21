/** Corta num fim de frase (ou, se não der, de palavra) para o texto não terminar no meio de uma palavra. */
export function cortar(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  const janela = texto.slice(0, max);
  const fim = Math.max(janela.lastIndexOf('. '), janela.lastIndexOf('! '), janela.lastIndexOf('? '));
  if (fim > max * 0.5) return janela.slice(0, fim + 1);
  return `${janela.slice(0, janela.lastIndexOf(' '))}…`;
}
