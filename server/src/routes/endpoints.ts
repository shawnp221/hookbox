import type { FastifyPluginAsync } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { canAccess, createEndpoint, findActiveEndpoint } from '../endpoints.js';

const describe = (ep: { token: string; expires_at: Date }) => ({
    token: ep.token,
    url: `${config.publicUrl}/h/${ep.token}`,
    expires_at: ep.expires_at,
});

export const endpointRoutes: FastifyPluginAsync = async (app) => {
    app.post('/endpoints', { schema: { summary: 'Create a capture endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const ep = await createEndpoint(null, req.ip, config.limits.anon.lifetimeHours);
        return reply.code(201).send(describe(ep));
    });

    app.get('/endpoints/:token', { schema: { summary: 'Get an endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const ep = await findActiveEndpoint((req.params as { token: string }).token);
        // 404, not 403: never reveal that someone else's endpoint exists.
        if (!ep || !canAccess(ep, null)) return reply.code(404).send({ error: 'not_found' });
        return describe(ep);
    });

    app.delete('/endpoints/:token', { schema: { summary: 'Delete an endpoint', tags: ['endpoints'] } }, async (req, reply) => {
        const ep = await findActiveEndpoint((req.params as { token: string }).token);
        if (!ep || !canAccess(ep, null)) return reply.code(404).send({ error: 'not_found' });
        await pool.query('DELETE FROM endpoints WHERE id = $1', [ep.id]);
        return reply.code(204).send();
    });
};