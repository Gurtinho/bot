import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// A API do Gemini NÃO informa a cota restante (sem headers nem campo na resposta), então o bot conta
// as próprias chamadas. Os limites vêm do .env (veja em aistudio.google.com/rate-limit):
//   GEMINI_LIMITE_MIN = pedidos por minuto, GEMINI_LIMITE_DIA = pedidos por dia (somando todos os modelos).
const FILE = 'data/cota.json';
const limiteMin = () => Number(process.env.GEMINI_LIMITE_MIN) || 0;
const limiteDia = () => Number(process.env.GEMINI_LIMITE_DIA) || 0;

interface Estado { dia: string; usadosDia: number; janela: number[] }

// O contador diário do Google zera à meia-noite do Pacífico.
const diaPT = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

function ler(): Estado {
  let e: Estado = { dia: diaPT(), usadosDia: 0, janela: [] };
  try { e = JSON.parse(readFileSync(FILE, 'utf8')); } catch { /* primeiro uso */ }
  if (e.dia !== diaPT()) e = { dia: diaPT(), usadosDia: 0, janela: [] };
  e.janela = e.janela.filter((t) => Date.now() - t < 60_000);
  return e;
}
function gravar(e: Estado) {
  mkdirSync('data', { recursive: true });
  writeFileSync(FILE, JSON.stringify(e));
}

let aviso: string | null = null;
/** Mensagem amigável da última recusa por cota (e limpa). Os handlers usam quando a IA devolve null. */
export const consumirAviso = () => { const a = aviso; aviso = null; return a; };

function horasAteZerar(): string {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hour12: false })
    .formatToParts(new Date());
  const h = Number(p.find((x) => x.type === 'hour')!.value) % 24;
  const m = Number(p.find((x) => x.type === 'minute')!.value);
  const min = (24 - h) * 60 - m;
  return min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min} min`;
}

/** Chame antes de cada pedido ao Gemini: espera a janela de 1 min se preciso e recusa se o dia acabou. */
export async function reservar(): Promise<void> {
  for (;;) {
    const e = ler();
    if (limiteDia() && e.usadosDia >= limiteDia()) {
      aviso = `⏳ A cota diária da IA acabou (${e.usadosDia}/${limiteDia()}). Volta em ~${horasAteZerar()}.`;
      throw new Error('COTA_DIA');
    }
    if (limiteMin() && e.janela.length >= limiteMin()) {
      const espera = 60_000 - (Date.now() - Math.min(...e.janela)) + 500;
      await new Promise((r) => setTimeout(r, Math.max(espera, 1000)));
      continue;
    }
    e.usadosDia++;
    e.janela.push(Date.now());
    gravar(e);
    return;
  }
}

/** Texto curto para o rodapé das mensagens que usam IA. */
export function rodapeIA(): string {
  const e = ler();
  const d = limiteDia(), m = limiteMin();
  if (!d && !m) return `🤖 IA: ${e.usadosDia} pedidos hoje`;
  const partes: string[] = [];
  if (d) partes.push(`${Math.max(d - e.usadosDia, 0)}/${d} hoje`);
  if (m) partes.push(`${Math.max(m - e.janela.length, 0)}/${m} neste minuto`);
  const apertado = (d && d - e.usadosDia <= Math.max(3, d * 0.1)) || (m && m - e.janela.length <= 1);
  return `🤖 IA restam ${partes.join(' · ')}${apertado ? ' ⚠️ vá com calma' : ''}`;
}
