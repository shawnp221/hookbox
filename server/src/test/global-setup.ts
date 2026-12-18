import { migrate } from '../migrate.js';
import { pool } from '../db.js';

export default async function setup() {
    await migrate();
    await pool.end();
}