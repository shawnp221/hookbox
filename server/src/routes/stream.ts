import type { FastifyPluginAsync } from 'fastify';
import type { ServerResponse } from 'node:http';
import { pool } from '../db.js';
import {authorize, canAccess, findActiveEndpoint} from '../endpoints.js';
import { subscribe, type CapturedEvent } from '../bus.js';

const openStreams = new Set<ServerResponse>();
export const openStreamCount = () => openStreams.size;
export function closeAllStreams() {
    for (const res of openStreams) res.end();
    openStreams.clear();
}

async function missedSince(endpointId: number, lastId: number): Promise<CapturedEvent[]> {
    const { rows } = await pool.query(
        `SELECT id, method, path, content_type, received_at, octet_length(body) AS size
       FROM captured_requests WHERE endpoint_id = $1 AND id > $2 ORDER BY id ASC LIMIT 500`,
        [endpointId, lastId],
    );
    return rows.map((r) => ({ ...r, received_at: r.received_at.toISOString() }));
}

export const streamRoutes: FastifyPluginAsync = async (app) => {
    app.get('/endpoints/:token/stream', {
        schema: { summary: 'Live feed (Server-Sent Events)', tags: ['requests'] },
    }, async (req, reply) => {
        const { token } = req.params as { token: string };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        const { ep } = auth;

        reply.hijack(); // we write the raw response ourselves from here on
        const res = reply.raw;
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no', // stop nginx-style proxies from buffering the stream
        });
        openStreams.add(res);
        res.write('retry: 3000\n\n');

        let lastSent = Number(req.headers['last-event-id']) || 0;
        const send = (ev: CapturedEvent) => {
            if (ev.id <= lastSent) return; // de-duplicate
            lastSent = ev.id;
            res.write(`id: ${ev.id}\nevent: request\ndata: ${JSON.stringify(ev)}\n\n`);
        };

        // 1) subscribe first, buffering live events while we replay
        let replaying = true;
        const buffered: CapturedEvent[] = [];
        const unsubscribe = subscribe(ep.id, (ev) => (replaying ? buffered.push(ev) : send(ev)));

        // 2) replay what the client missed, 3) flush the buffer
        if (lastSent > 0) for (const ev of await missedSince(ep.id, lastSent)) send(ev);
        replaying = false;
        buffered.sort((a, b) => a.id - b.id).forEach(send);

        const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
        req.raw.on('close', () => {
            clearInterval(heartbeat);
            unsubscribe();
            openStreams.delete(res);
        });
    });
};