import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { findActiveEndpoint } from '../endpoints.js';
import { publish } from '../bus.js';

export const captureRoutes: FastifyPluginAsync = async (app) => {
    // Every content type arrives as raw bytes, untouched.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    const opts = { bodyLimit: config.limits.maxBodyBytes };

    async function capture(req: FastifyRequest, reply: FastifyReply) {
        const { token } = req.params as { token: string };
        const ep = await findActiveEndpoint(token);
        if (!ep) return reply.code(404).send({ error: 'not_found' });

        const url = new URL(req.url, 'http://placeholder');
        const subpath = url.pathname.slice(`/h/${token}`.length) || '/';
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const contentType = req.headers['content-type'] ?? null;

        const { rows } = await pool.query(
            `INSERT INTO captured_requests
         (endpoint_id, method, path, query, headers, body, content_type, source_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, received_at`,
            [ep.id, req.method, subpath, JSON.stringify(Object.fromEntries(url.searchParams)),
                JSON.stringify(req.headers), body, contentType, req.ip],
        );

        publish(ep.id, {
            id: rows[0].id, method: req.method, path: subpath, content_type: contentType,
            received_at: rows[0].received_at.toISOString(), size: body.length,
        });
        return reply.code(200).send('OK');
    }

    app.all('/h/:token', opts, capture);
    app.all('/h/:token/*', opts, capture);
};