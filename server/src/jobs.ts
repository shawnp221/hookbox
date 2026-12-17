import { pool } from './db.js';

export async function purgeExpired(batchSize = 100): Promise<number> {
    let total = 0;
    for (;;) {
        const { rowCount } = await pool.query(
            `DELETE FROM endpoints WHERE id IN (
         SELECT id FROM endpoints WHERE expires_at < now() ORDER BY expires_at LIMIT $1)`,
            [batchSize],
        ); // captured_requests rows go with them via ON DELETE CASCADE
        total += rowCount ?? 0;
        if ((rowCount ?? 0) < batchSize) break;
    }
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    return total;
}