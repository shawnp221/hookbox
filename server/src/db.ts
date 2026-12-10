import pg from 'pg';
import { config } from './config.js'

pg.types.setTypeParser(20, (v) => Number(v));
export const pool = new pg.Pool({ connectionString:
config.databaseUrl, max: 10});