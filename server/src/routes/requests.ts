import type { FastifyPluginAsync } from 'fastify';
import { pool } from '../db.js';
import { authorize } from '../endpoints.js';
import {hit} from "../ratelimit.js";
import {config} from "../config.js";
import {replay} from "../replay.js";

function decodeText(buf: Buffer): string | null {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return null; }
}

export const requestRoutes: FastifyPluginAsync = async (app) => {
    app.get('/endpoints/:token/requests', {
        schema: {
            summary: 'List captured requests, newest first, cursor paginated',
            tags: ['requests'],
            querystring: {
                type: 'object',
                properties: {
                    limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
                    before: { type: 'integer', minimum: 1 },
                    method: { type: 'string', maxLength: 10 },
                    q: { type: 'string', maxLength: 200 },
                },
            },
        },
    }, async (req, reply) => {
        const { token } = req.params as { token: string };
        const { limit = 50, before, method, q } = req.query as {
            limit?: number; before?: number; method?: string; q?: string;
        };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        const { ep } = auth;

        const { rows } = await pool.query(
            `SELECT id, method, path, content_type, received_at, octet_length(body) AS size
         FROM captured_requests
        WHERE endpoint_id = $1
          AND ($2::bigint IS NULL OR id < $2)
          AND ($3::text IS NULL OR method = $3)
          AND ($4::text IS NULL OR strpos(
                lower(path || ' ' || headers::text || ' ' || encode(body, 'escape')), lower($4)) > 0)
        ORDER BY id DESC
        LIMIT $5`,
            [ep.id, before ?? null, method?.toUpperCase() ?? null, q ?? null, limit + 1],
        );
        const hasMore = rows.length > limit;
        const items = hasMore ? rows.slice(0, limit) : rows;
        return { items, next_cursor: hasMore ? items[items.length - 1].id : null };
    });

    app.get('/endpoints/:token/requests/:id', {
        schema: {
            summary: 'Get one captured request in full',
            tags: ['requests'],
            params: { type: 'object', properties: { id: { type: 'integer' } } },
        },
    }, async (req, reply) => {
        const { token, id } = req.params as { token: string; id: number };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        const { ep } = auth;

        const { rows } = await pool.query(
            `SELECT id, method, path, query, headers, body, content_type, source_ip, received_at
         FROM captured_requests WHERE id = $1 AND endpoint_id = $2`, // both conditions matter
            [id, ep.id],
        );
        if (!rows[0]) return reply.code(404).send({ error: 'not_found' });
        const { body, ...rest } = rows[0];
        return { ...rest, size: body.length, body_text: decodeText(body), body_base64: body.toString('base64') };
    });

    app.delete('/endpoints/:token/requests/:id', {
        schema: {
            summary: 'Delete one captured request',
            tags: ['requests'],
            params: { type: 'object', properties: { id: { type: 'integer' } } },
        },
    }, async (req, reply) => {
        const { token, id } = req.params as { token: string; id: number };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        const { ep } = auth;

        await pool.query('DELETE FROM captured_requests WHERE id = $1 AND endpoint_id = $2', [id, ep.id]);
        return reply.code(204).send();
    });


    app.post('/endpoints/:token/requests/:id/replay', {
        schema: {
            summary: 'Replay a captured request to a public URL (signed-in only)',
            tags: ['requests'],
            params: { type: 'object', properties: { id: { type: 'integer' } } },
            body: {
                type: 'object', required: ['url'], additionalProperties: false,
                properties: { url: { type: 'string', maxLength: 2048 } },
            },
        },
    }, async (req, reply) => {
        const { token, id } = req.params as { token: string; id: number };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        if (!auth.user) return reply.code(401).send({ error: 'sign_in_required' });

        const rl = hit(`replay:${auth.user.id}`, config.limits.replayPerMin);
        if (!rl.allowed) return reply.code(429).header('Retry-After', String(rl.retryAfter)).send({ error: 'rate_limited' });

        const { rows } = await pool.query(
            'SELECT method, headers, body FROM captured_requests WHERE id = $1 AND endpoint_id = $2',
            [id, auth.ep.id],
        );
        if (!rows[0]) return reply.code(404).send({ error: 'not_found' });

        try {
            return await replay((req.body as { url: string }).url, rows[0]);
        } catch (err) {
            const known = ['invalid_url', 'scheme_not_allowed', 'blocked_address'];
            const code = known.find((k) => String((err as Error).message).includes(k)) ?? 'request_failed';
            return reply.code(400).send({ error: code });
        }
    });
};