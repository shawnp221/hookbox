import type { FastifyPluginAsync } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { getUser } from '../auth.js';
import {authorize, countActive, createEndpoint} from '../endpoints.js';
import {hit} from "../ratelimit.js";

const describe = (ep: { token: string; expires_at: Date }) => ({
    token: ep.token,
    url: `${config.publicUrl}/h/${ep.token}`,
    expires_at: ep.expires_at,
});

export const endpointRoutes: FastifyPluginAsync = async (app) => {
    app.post('/endpoints', { schema: { summary: 'Create a capture endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const user = await getUser(req);
        if (!hit(`create:${req.ip}`, 10).allowed) return reply.code(429).send({ error: 'rate_limited' });
        const used = await countActive(user ? { ownerId: user.id } : { ip: req.ip });
        const cap = user ? config.limits.user.maxEndpoints : config.limits.anon.maxEndpointsPerIp;
        if (used >= cap) return reply.code(429).send({ error: 'endpoint_limit', limit: cap });
        const tier = user ? config.limits.user : config.limits.anon;
        const ep = await createEndpoint(user?.id ?? null, req.ip, tier.lifetimeHours);
        return reply.code(201).send(describe(ep));
    });

    app.get('/my/endpoints', { schema: { summary: 'List my endpoints', tags: ['endpoints'] } }, async (req, reply) => {
        const user = await getUser(req);
        if (!user) return reply.code(401).send({ error: 'unauthorized' });
        const { rows } = await pool.query(
            'SELECT token, expires_at FROM endpoints WHERE owner_id = $1 AND expires_at > now() ORDER BY id DESC',
            [user.id],
        );
        return rows.map(describe);
    });

    app.get('/endpoints/:token', { schema: { summary: 'Get an endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const { token } = req.params as { token: string };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        return describe(auth.ep);
    });

    app.delete('/endpoints/:token', { schema: { summary: 'Delete an endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const { token } = req.params as { token: string };
        const auth = await authorize(req, token);
        if (!auth) return reply.code(404).send({ error: 'not_found' });
        await pool.query('DELETE FROM endpoints WHERE id = $1', [auth.ep.id]);
        return reply.code(204).send();
    });
};