import dns from 'node:dns';
import net from 'node:net';
import { Agent, request, type Dispatcher } from 'undici';

export function isPrivateIp(ip: string): boolean {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return (
            a === 0 || a === 10 || a === 127 ||
            (a === 169 && b === 254) ||            // link-local, cloud metadata
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 100 && b >= 64 && b <= 127) ||  // carrier-grade NAT
            a >= 224                               // multicast and reserved
        );
    }
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('::ffff:')) {            // IPv4-mapped IPv6
        const rest = v.slice(7);
        return net.isIPv4(rest) ? isPrivateIp(rest) : true; // hex form: treat as private
    }
    return ['fc', 'fd', 'fe8', 'fe9', 'fea', 'feb'].some((p) => v.startsWith(p)); // unique-local, link-local
}

export function validateTarget(raw: string): URL {
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error('invalid_url'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme_not_allowed');
    const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new Error('blocked_address');
    if (net.isIP(host) && isPrivateIp(host)) throw new Error('blocked_address'); // literals skip DNS
    return u;
}

// Runs at connect time; the address we vet is the address we connect to (defeats DNS rebinding).
function safeLookup(hostname: string, options: dns.LookupOptions, cb: (...args: any[]) => void) {
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
        if (err) return cb(err);
        const list = addrs as dns.LookupAddress[];
        if (list.length === 0 || list.some((a) => isPrivateIp(a.address))) return cb(new Error('blocked_address'));
        if (options.all) return cb(null, list);
        cb(null, list[0].address, list[0].family);
    });
}

const agent = new Agent({ connect: { lookup: safeLookup as any, timeout: 5000 } });

export type StoredRequest = { method: string; headers: Record<string, string | string[]>; body: Buffer };
const DROP = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'x-forwarded-for', 'x-forwarded-proto']);
const MAX_RESPONSE = 1024 * 1024;

export async function replay(target: string, stored: StoredRequest) {
    const url = validateTarget(target);
    const headers = Object.fromEntries(Object.entries(stored.headers).filter(([k]) => !DROP.has(k)));

    // undici.request() does NOT follow redirects, which is what we want.
    const res = await request(url, {
        method: stored.method as Dispatcher.HttpMethod,
        headers,
        body: stored.method === 'GET' || stored.method === 'HEAD' ? undefined : stored.body,
        dispatcher: agent,
        headersTimeout: 10_000,
        bodyTimeout: 10_000,
    });

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Buffer>) {
        size += (chunk as Buffer).length;
        if (size > MAX_RESPONSE) { res.body.destroy(); break; }
        chunks.push(chunk as Buffer);
    }
    return {
        status: res.statusCode,
        truncated: size > MAX_RESPONSE,
        body_preview: Buffer.concat(chunks).toString('utf8').slice(0, 4096),
    };
}