import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import { pool } from './db.js';
import { metrics } from './metrics.js';
import { authRoutes } from './routes/auth.js';
import { endpointRoutes } from './routes/endpoints.js';
import { requestRoutes } from './routes/requests.js';
import { streamRoutes, openStreamCount } from './routes/stream.js';
import { captureRoutes } from './routes/capture.js';

// Endpoint tokens are credentials, so they must never reach the logs.
const scrub = (url: string) =>
    url.startsWith('/h/')
        ? '/h/:token'
        : url.split('/').map((seg, i, all) => (all[i - 1] === 'endpoints' ? ':token' : seg)).join('/');

export async function buildApp() {
    const app = Fastify({
        logger: process.env.NODE_ENV === 'test' ? false : {
            level: process.env.LOG_LEVEL ?? 'info',
            serializers: {
                req: (req: FastifyRequest) => ({ method: req.method, url: scrub(req.url), ip: req.ip }),
            },
        },
        genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
        trustProxy: true, // only safe behind a proxy you trust
    });

    app.addHook('onSend', async (req, reply, payload) => {
        reply.header('x-request-id', req.id);
        return payload;
    });

    await app.register(cookie);
    await app.register(swagger, { openapi: { info: { title: 'Hookbox API', version: '1.0.0' } } });
    await app.register(swaggerUi, { routePrefix: '/docs' });

    app.get('/healthz', async () => {
        await pool.query('SELECT 1');
        return { ok: true };
    });

    app.get('/metrics', async (_req, reply) => {
        reply.type('text/plain');
        return [
            `hookbox_captures_total ${metrics.captures}`,
            `hookbox_rate_limited_total ${metrics.rateLimited}`,
            `hookbox_sse_connections ${openStreamCount()}`,
        ].join('\n') + '\n';
    });

    await app.register(authRoutes);
    await app.register(endpointRoutes, { prefix: '/api' });
    await app.register(requestRoutes, { prefix: '/api' });
    await app.register(streamRoutes, { prefix: '/api' });
    await app.register(captureRoutes);

    // Production only: serve the built React app, with a fallback so /e/<token> pages load.
    if (config.isProd) {
        await app.register(fastifyStatic, { root: path.resolve('public'), wildcard: false });
        app.setNotFoundHandler((req, reply) => {
            const isApi = ['/api', '/h/', '/auth'].some((p) => req.url.startsWith(p));
            if (req.method === 'GET' && !isApi) return reply.sendFile('index.html');
            return reply.code(404).send({ error: 'not_found' });
        });
    }

    return app;
}