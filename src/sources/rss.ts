import { XMLParser } from 'fast-xml-parser';
import { FILTRO_NOTICIAS, RSS_FEEDS } from '../config.js';
import { getText } from '../http.js';
import { cortar } from '../texto.js';
import type { Alerta } from '../types.js';

const parser = new XMLParser();

const decode = (s: string) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

export async function noticias(): Promise<Alerta[]> {
  const out: Alerta[] = [];
  for (const feed of RSS_FEEDS) {
    const xml = parser.parse(await getText(feed.url));
    const items: any[] = [xml?.rss?.channel?.item ?? []].flat();
    for (const i of items) {
      const corpo = decode(String(i.description ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (!FILTRO_NOTICIAS.some((re) => re.test(`${i.title} ${corpo}`))) continue;
      out.push({
        id: `rss:${i.guid?.['#text'] ?? i.guid ?? i.link}`,
        fonte: feed.nome,
        titulo: String(i.title),
        descricao: cortar(corpo, 500),
        url: i.link,
        data: i.pubDate,
      });
    }
  }
  return out;
}
