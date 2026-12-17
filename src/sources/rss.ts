import { XMLParser } from 'fast-xml-parser';
import { PALAVRAS_CHAVE, RSS_FEEDS } from '../config.js';
import { getText } from '../http.js';
import type { Alerta } from '../types.js';

const parser = new XMLParser();

export async function noticias(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const feed of RSS_FEEDS) {
    const xml = parser.parse(await getText(feed.url));
    const items: any[] = [xml?.rss?.channel?.item ?? []].flat();
    for (const i of items) {
      const texto = `${i.title} ${i.description ?? ''}`.toLowerCase();
      if (!PALAVRAS_CHAVE.some((k) => texto.includes(k))) continue;
      out.push({
        id: `rss:${i.guid?.['#text'] ?? i.guid ?? i.link}`,
        fonte: feed.nome,
        titulo: String(i.title),
        descricao: String(i.description ?? '').replace(/<[^>]+>/g, '').slice(0, 400),
        url: i.link,
        data: i.pubDate,
      });
    }
  }
  return out;
}
