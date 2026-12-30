import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { rootCertificates } from 'node:tls';

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as T;
}

export async function getText(url: string): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return await r.text();
}

// O portal nacional da NF-e não envia a cadeia completa do certificado; estes intermediários
// (Let's Encrypt, conferidos contra a raiz ISRG X1) completam a cadeia sem desligar a verificação TLS.
const ca = [...rootCertificates, readFileSync('certs/letsencrypt-yr.pem', 'utf8')];

/** GET para os portais .fazenda.gov.br: completa a cadeia TLS, segue redirects e devolve os cookies. */
export function baixarFazenda(url: string, cookies: string[] = [], saltos = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = get(url, { ca, headers: { 'User-Agent': 'Mozilla/5.0', Cookie: cookies.join('; ') } }, (r) => {
      const novos = [...cookies, ...(r.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]!)];
      if (r.statusCode && r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && saltos < 5) {
        r.resume();
        return resolve(baixarFazenda(new URL(r.headers.location, url).href, novos, saltos + 1));
      }
      if (r.statusCode !== 200) {
        r.resume();
        return reject(new Error(`${r.statusCode} ${url}`));
      }
      const partes: Buffer[] = [];
      r.on('data', (d: Buffer) => partes.push(d));
      r.on('end', () => resolve(Buffer.concat(partes)));
      r.on('error', reject);
    });
    req.setTimeout(30_000, () => req.destroy(new Error(`timeout ${url}`)));
    req.on('error', reject);
  });
}
