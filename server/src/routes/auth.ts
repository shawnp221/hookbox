import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { createSession, destroySession, getUser } from '../auth.js';

const cookieBase = { httpOnly: true, sameSite: 'lax' as const, secure: config.isProd, path: '/' };

export const authRoutes: FastifyPluginAsync = async (app) => {
    app.get('/auth/github', async (_req, reply) => {
        const state = randomBytes(16).toString('base64url');
        reply.setCookie('oauth_state', state, { ...cookieBase, maxAge: 600 });
        const params = new URLSearchParams({
            client_id: config.github.clientId,
            redirect_uri: `${config.publicUrl}/auth/github/callback`,
            state,
        });
        return reply.redirect(`https://github.com/login/oauth/authorize?${params}`);
    });

    app.get('/auth/github/callback', async (req, reply) => {
        const { code, state } = req.query as { code?: string; state?: string };
        if (!code || !state || state !== req.cookies.oauth_state) {
            return reply.code(400).send({ error: 'bad_state' });
        }
        reply.clearCookie('oauth_state', { path: '/' });

        const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: config.github.clientId,
                client_secret: config.github.clientSecret,
                code,
            }),
        });
        const { access_token } = (await tokenRes.json()) as { access_token?: string };
        if (!access_token) return reply.code(400).send({ error: 'oauth_failed' });

        const ghRes = await fetch('https://api.github.com/user', {
            headers: { Authorization: `Bearer ${access_token}`, 'User-Agent': 'hookbox' },
        });
        const gh = (await ghRes.json()) as { id: number; login: string };

        const { rows } = await pool.query(
            `INSERT INTO users (github_id, login) VALUES ($1, $2)
       ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login
       RETURNING id`,
            [gh.id, gh.login],
        );
        const sid = await createSession(rows[0].id);
        reply.setCookie('sid', sid, { ...cookieBase, maxAge: 7 * 24 * 3600 });
        return reply.redirect('/');
    });

    app.get('/api/me', async (req) => ({ user: await getUser(req) }));

    app.post('/auth/logout', async (req, reply) => {
        if (req.cookies.sid) await destroySession(req.cookies.sid);
        reply.clearCookie('sid', { path: '/' });
        return reply.code(204).send();
    });
};