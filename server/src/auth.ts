import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { pool } from './db.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export type User = { id: number; login: string };

export async function createSession(userId: number): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    await pool.query(
        `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '7 days')`,
        [sha(raw), userId],
    );
    return raw; // goes in the cookie; only its hash is stored
}

export async function getUser(req: FastifyRequest): Promise<User | null> {
    const raw = req.cookies.sid;
    if (!raw) return null;
    const { rows } = await pool.query(
        `SELECT u.id, u.login FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
        [sha(raw)],
    );
    return rows[0] ?? null;
}

export const destroySession = (raw: string) => pool.query('DELETE FROM sessions WHERE id = $1', [sha(raw)]);