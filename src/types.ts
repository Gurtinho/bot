export interface Alerta {
  /** Identificador estável; usado para não notificar duas vezes. */
  id: string;
  fonte: string;
  titulo: string;
  descricao?: string;
  /** Link principal (PDF da NT, ficha da proposição, matéria). */
  url?: string;
  /** Página de listagem de onde o item veio, quando diferente do link principal. */
  pagina?: string;
  data?: string;
  /** Marca links que entregam PDF sem a extensão na URL. */
  pdf?: boolean;
}
