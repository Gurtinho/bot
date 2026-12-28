/** Proposições centrais da reforma, acompanhadas sempre (Câmara dados abertos). */
export const PROPOSICOES = [
  { sigla: 'PEC', numero: 45, ano: 2019, apelido: 'EC 132/2023 – reforma constitucional' },
  { sigla: 'PLP', numero: 68, ano: 2024, apelido: 'LC 214/2025 – IBS, CBS e IS' },
  { sigla: 'PLP', numero: 108, ano: 2024, apelido: 'Comitê Gestor do IBS / ITCMD' },
] as const;

export const INTERVALO_MIN = Number(process.env.INTERVALO_MIN ?? 30);
