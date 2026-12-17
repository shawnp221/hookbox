import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { pool } from './db.js';
import { endpointRoutes } from './routes/endpoints.js';
import { captureRoutes } from './routes/capture.js';
import { requestRoutes} from "./routes/requests.js";
import { streamRoutes} from "./routes/stream.js";
import { authRoutes} from "./routes/auth.js";

export async function buildApp() {
    const app = Fastify({ logger: process.env.NODE_ENV !== 'test', trustProxy: true });
    await app.register(cookie);
    await app.register(swagger, { openapi: { info: { title: 'Hookbox API', version: '1.0.0' } } });
    await app.register(swaggerUi, { routePrefix: '/docs' });
    await app.register(endpointRoutes, { prefix: '/api' });
    await app.register(captureRoutes);
    await app.register(requestRoutes, { prefix: '/api' });
    await app.register(streamRoutes, { prefix: '/api' });
    await app.register(authRoutes);

    app.get('/healthz', async () => {
        await pool.query('SELECT 1');
        return { ok: true };
    });

    return app;
}