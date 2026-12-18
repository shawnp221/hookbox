import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { purgeExpired } from './jobs.js';
import { migrate } from './migrate.js';
import { closeAllStreams } from './routes/stream.js';

await migrate(); // fine for a single instance; run migrations as a release step if you scale out
const app = await buildApp();
await app.listen({ port: config.port, host: config.host });

// Expiry cleanup: once at boot, then every 5 minutes.
const runPurge = () =>
    purgeExpired()
        .then((n) => { if (n) app.log.info({ purged: n }, 'expired endpoints removed'); })
        .catch((err) => app.log.error(err));
void runPurge();
const timer = setInterval(runPurge, 5 * 60_000);

// Graceful shutdown: finish in-flight work, close live streams, close the database.
let shuttingDown = false;
async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    clearInterval(timer);
    closeAllStreams();   // long-lived SSE connections would otherwise block close()
    await app.close();   // stop accepting, let in-flight requests finish
    await pool.end();
    process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));