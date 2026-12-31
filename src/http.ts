import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { connect, rootCertificates } from 'node:tls';

// O Node desiste de cada endereço em 250 ms; os portais do governo às vezes demoram mais só para conectar.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as T;
}

export async function getText(url: string, limiteMs = 20_000): Promise<string> {
  const r = await fetch(url, { signal: AbortSignal.timeout(limiteMs) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return await r.text();
}

// O portal nacional da NF-e não envia a cadeia completa do certificado. Estes intermediários (Let's Encrypt)
// completam a cadeia sem desligar a verificação TLS; se o portal trocar de emissor, completarCadeia() acha o novo.
let intermediarios: string[] = [];
try { intermediarios = [readFileSync('certs/letsencrypt-yr.pem', 'utf8')]; } catch { /* completarCadeia() resolve */ }

const CADEIA_INCOMPLETA = /UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE/;
const assinadoPor = (c: X509Certificate, emissor: X509Certificate) => c.checkIssued(emissor) && c.verify(emissor.publicKey);
const vigente = (c: X509Certificate) => Date.parse(c.validFrom) <= Date.now() && Date.now() <= Date.parse(c.validTo);

/**
 * Sobe a cadeia a partir do certificado do site, baixando os emissores que ele mesmo indica (AIA).
 * Só devolve algo se cada assinatura conferir até uma raiz confiável do Node; senão lança erro.
 */
export async function completarCadeia(
  folha: X509Certificate,
  baixar = async (u: string) => {
    const r = await fetch(u, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`emissor do certificado: ${r.status} ${u}`);
    return Buffer.from(await r.arrayBuffer());
  },
  raizes: readonly string[] = rootCertificates,
): Promise<string[]> {
  const confiaveis = raizes.map((p) => new X509Certificate(p)).filter(vigente);
  const cadeia: string[] = [];
  let atual = folha;
  for (let n = 0; n < 4; n++) {
    if (confiaveis.some((r) => assinadoPor(atual, r))) return cadeia;
    const url = /CA Issuers - URI:(http:\/\/[^\s"]+)/.exec(atual.infoAccess ?? '')?.[1];
    if (!url) break;
    const emissor = new X509Certificate(await baixar(url));
    if (!emissor.ca || !vigente(emissor) || !assinadoPor(atual, emissor)) break;
    cadeia.push(emissor.toString());
    atual = emissor;
  }
  throw new Error('certificado do portal não chega a uma raiz confiável');
}

/** Só lê o certificado apresentado; nenhum dado é trocado nesta conexão não verificada. */
const certificadoDe = (host: string) =>
  new Promise<X509Certificate>((resolve, reject) => {
    const s = connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
      const c = s.getPeerX509Certificate();
      s.destroy();
      if (c) resolve(c); else reject(new Error('sem certificado'));
    });
    s.setTimeout(15_000, () => s.destroy(new Error(`timeout ${host}`)));
    s.on('error', reject);
  });

/** GET para os portais .fazenda.gov.br, consertando a cadeia TLS incompleta quando preciso. */
export async function baixarFazenda(url: string): Promise<Buffer> {
  try {
    return await obter(url);
  } catch (e) {
    if (!CADEIA_INCOMPLETA.test((e as NodeJS.ErrnoException).code ?? '')) throw e;
    intermediarios = await completarCadeia(await certificadoDe(new URL(url).hostname));
    return obter(url);
  }
}

/** Segue redirects devolvendo os cookies (o portal exige). */
function obter(url: string, cookies: string[] = [], saltos = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = get(url, { ca: [...rootCertificates, ...intermediarios], headers: { 'User-Agent': 'Mozilla/5.0', Cookie: cookies.join('; ') } }, (r) => {
      const novos = [...cookies, ...(r.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]!)];
      if (r.statusCode && r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && saltos < 5) {
        r.resume();
        return resolve(obter(new URL(r.headers.location, url).href, novos, saltos + 1));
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
