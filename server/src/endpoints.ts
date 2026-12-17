import { randomBytes } from 'node:crypto';
import { pool } from './db.js';
import type { FastifyRequest } from 'fastify';
import { getUser } from './auth.js';

export type Endpoint = { id: number; token: string; owner_id: number | null; expires_at: Date };

export const newToken = () => randomBytes(16).toString('base64url'); // 128 bits of entropy

export async function createEndpoint(ownerId: number | null, ip: string, lifetimeHours: number): Promise<Endpoint> {
    const { rows } = await pool.query(
        `INSERT INTO endpoints (token, owner_id, creator_ip, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4))
     RETURNING id, token, owner_id, expires_at`,
        [newToken(), ownerId, ip, lifetimeHours],
    );
    return rows[0];
}

// Expiry is enforced here, on every read, not only by the cleanup job.
export async function findActiveEndpoint(token: string): Promise<Endpoint | null> {
    const { rows } = await pool.query(
        'SELECT id, token, owner_id, expires_at FROM endpoints WHERE token = $1 AND expires_at > now()',
        [token],
    );
    return rows[0] ?? null;
}

// Anonymous endpoints are readable by anyone holding the URL; owned ones only by the owner.
export const canAccess = (ep: Endpoint, userId: number | null) =>
    ep.owner_id === null || ep.owner_id === userId;

export async function authorize(req: FastifyRequest, token: string) {
    const ep = await findActiveEndpoint(token);
    const user = await getUser(req);
    return ep && canAccess(ep, user?.id ?? null) ? { ep, user } : null;
}

export async function countActive(by: { ownerId: number } | { ip: string }): Promise<number> {
    const { rows } = 'ownerId' in by
        ? await pool.query('SELECT count(*) AS n FROM endpoints WHERE owner_id = $1 AND expires_at > now()', [by.ownerId])
        : await pool.query('SELECT count(*) AS n FROM endpoints WHERE creator_ip = $1 AND owner_id IS NULL AND expires_at > now()', [by.ip]);
    return rows[0].n;
}