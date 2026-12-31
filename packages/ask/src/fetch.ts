import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv6');
}

/** IPv4 written inside IPv6 (`::ffff:10.0.0.1`) is judged as the IPv4 it is. */
export function isPrivateAddress(address: string): boolean {
  return PRIVATE.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * The addresses come from a search engine and from other people's redirects, and
 * the model and the search engine sit unprotected on the same private network.
 * This looks the name up before connecting, so a name that changes its answer in
 * between still gets through: the full defence is a firewall rule.
 */
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${url.protocol} is not allowed`);
  if (url.username || url.password) throw new Error('credentials in the address are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error(`${host} is a private address`);
}

export interface FetchedPage {
  /** Where the redirects ended. */
  url: string;
  html: string;
}

export type FetchPage = (url: string) => Promise<FetchedPage>;

export function pageFetcher(options: { timeoutMs?: number; allowPrivate?: boolean } = {}): FetchPage {
  return async (start) => {
    const signal = AbortSignal.timeout(options.timeoutMs ?? 8_000);
    let url = new URL(start);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!options.allowPrivate) await assertPublic(url);
      const response = await fetch(url, {
        headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'agenticschema' },
        redirect: 'manual',
        signal,
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      const type = response.headers.get('content-type') ?? '';
      if (!response.ok || !/html/i.test(type)) {
        await response.body?.cancel();
        throw new Error(response.ok ? `not a web page (${type || 'no type'})` : `HTTP ${response.status}`);
      }
      return { url: url.href, html: decodeHtml(await readUpTo(response, MAX_BYTES), type) };
    }
    throw new Error('too many redirects');
  };
}

async function readUpTo(response: Response, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    // Leaving the loop cancels the download.
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
      size += chunk.byteLength;
      if (size >= max) break;
    }
  }
  return Buffer.concat(chunks).subarray(0, max);
}

/** The header wins, then the page's own `<meta>`. A snippet full of `Ã¨` is not word for word. */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const charset =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
