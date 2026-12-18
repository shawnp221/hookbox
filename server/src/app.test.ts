import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { createSession } from './auth.js';
import { createEndpoint } from './endpoints.js';
import { purgeExpired } from './jobs.js';

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
afterAll(async () => { await app.close(); await pool.end(); });

const post = (token: string, payload: string | Buffer, sub = '') =>
    app.inject({ method: 'POST', url: `/h/${token}${sub}`, payload });

describe('capture', () => {
    it('stores the exact bytes sent', async () => {
        const ep = await createEndpoint(null, 'test', 24);
        const payload = '{ "a":   1 }'; // odd whitespace on purpose
        const res = await app.inject({
            method: 'POST', url: `/h/${ep.token}/stripe?x=1`,
            headers: { 'content-type': 'application/json' }, payload,
        });
        expect(res.statusCode).toBe(200);

        const list = (await app.inject({ url: `/api/endpoints/${ep.token}/requests` })).json();
        const detail = (await app.inject({ url: `/api/endpoints/${ep.token}/requests/${list.items[0].id}` })).json();
        expect(detail.body_text).toBe(payload);
        expect(detail.path).toBe('/stripe');
        expect(detail.query).toEqual({ x: '1' });
    });

    it('returns 404 for unknown and expired tokens', async () => {
        expect((await post('nope', 'x')).statusCode).toBe(404);
        const ep = await createEndpoint(null, 'test', 24);
        await pool.query(`UPDATE endpoints SET expires_at = now() - interval '1 minute' WHERE id = $1`, [ep.id]);
        expect((await post(ep.token, 'x')).statusCode).toBe(404);
    });

    it('rejects bodies over the size limit with 413', async () => {
        const ep = await createEndpoint(null, 'test', 24);
        expect((await post(ep.token, Buffer.alloc(config.limits.maxBodyBytes + 1))).statusCode).toBe(413);
    });

    it('rate limits a noisy endpoint', async () => {
        const ep = await createEndpoint(null, 'test', 24);
        const limit = config.limits.anon.capturePerMin;
        const results = await Promise.all(
            Array.from({ length: limit + 5 }, () => post(ep.token, 'x')),
        );
        const limited = results.filter((r) => r.statusCode === 429);
        expect(limited.length).toBe(5);
        expect(limited[0].headers['retry-after']).toBeDefined();
    });

    it('keeps only the newest maxRequests rows', async () => {
        const { anon } = config.limits;
        const saved = { rate: anon.capturePerMin, max: anon.maxRequests };
        anon.capturePerMin = 100_000;
        anon.maxRequests = 20;
        try {
            const ep = await createEndpoint(null, 'test', 24);
            for (let i = 0; i < 30; i++) await post(ep.token, `n=${i}`);
            await new Promise((r) => setTimeout(r, 300)); // trimming is fire-and-forget
            const { rows } = await pool.query('SELECT count(*)::int AS n FROM captured_requests WHERE endpoint_id = $1', [ep.id]);
            expect(rows[0].n).toBe(20);
        } finally {
            anon.capturePerMin = saved.rate;
            anon.maxRequests = saved.max;
        }
    });
});

describe('read API', () => {
    it('paginates without duplicates even when new requests arrive mid-browse', async () => {
        const ep = await createEndpoint(null, 'test', 24);
        for (let i = 0; i < 30; i++) await post(ep.token, `n=${i}`);
        const page1 = (await app.inject({ url: `/api/endpoints/${ep.token}/requests?limit=10` })).json();
        await post(ep.token, 'late'); // new data lands between page loads
        const page2 = (await app.inject({
            url: `/api/endpoints/${ep.token}/requests?limit=10&before=${page1.next_cursor}`,
        })).json();
        const ids = [...page1.items, ...page2.items].map((i: { id: number }) => i.id);
        expect(new Set(ids).size).toBe(20);
    });

    it('does not leak one endpoint\'s requests through another endpoint\'s URL', async () => {
        const a = await createEndpoint(null, 'test', 24);
        const b = await createEndpoint(null, 'test', 24);
        await post(a.token, 'secret');
        const id = (await app.inject({ url: `/api/endpoints/${a.token}/requests` })).json().items[0].id;
        expect((await app.inject({ url: `/api/endpoints/${b.token}/requests/${id}` })).statusCode).toBe(404);
    });
});

describe('ownership and expiry', () => {
    it('hides owned endpoints from everyone but the owner', async () => {
        const { rows } = await pool.query(
            `INSERT INTO users (github_id, login) VALUES (999001, 'tester')
       ON CONFLICT (github_id) DO UPDATE SET login = 'tester' RETURNING id`);
        const ep = await createEndpoint(rows[0].id, 'test', 168);
        expect((await app.inject({ url: `/api/endpoints/${ep.token}` })).statusCode).toBe(404);
        const sid = await createSession(rows[0].id);
        expect((await app.inject({ url: `/api/endpoints/${ep.token}`, cookies: { sid } })).statusCode).toBe(200);
        expect((await post(ep.token, 'x')).statusCode).toBe(200); // capture never needs login
    });

    it('purgeExpired deletes expired endpoints and their requests', async () => {
        const ep = await createEndpoint(null, 'test', 24);
        await post(ep.token, 'x');
        await pool.query(`UPDATE endpoints SET expires_at = now() - interval '1 minute' WHERE id = $1`, [ep.id]);
        await purgeExpired();
        const { rows } = await pool.query(
            `SELECT (SELECT count(*) FROM endpoints WHERE id = $1)::int AS e,
              (SELECT count(*) FROM captured_requests WHERE endpoint_id = $1)::int AS r`, [ep.id]);
        expect(rows[0]).toEqual({ e: 0, r: 0 });
    });
});