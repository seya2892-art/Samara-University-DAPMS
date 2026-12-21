import mysql, { type Pool, type PoolOptions } from 'mysql2/promise';

/**
 * Production MySQL 8.0+ connection pool module for permanent online hosting.
 * Activated when DB_DRIVER=mysql and MYSQL_HOST/MYSQL_USER/MYSQL_DATABASE are configured.
 * Uses prepared statements (`pool.execute`) and strict UTF-8 (utf8mb4) for Ethiopic/Amharic text.
 */
let pool: Pool | null = null;

export function isMysqlConfigured(): boolean {
  return Boolean(
    process.env.DB_DRIVER === 'mysql' &&
      process.env.MYSQL_HOST &&
      process.env.MYSQL_USER &&
      process.env.MYSQL_DATABASE
  );
}

export function getMysqlPool(): Pool {
  if (!isMysqlConfigured()) {
    throw new Error('MySQL is not configured. Set DB_DRIVER=mysql, MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE.');
  }
  if (!pool) {
    const config: PoolOptions = {
      host: process.env.MYSQL_HOST,
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD || '',
      database: process.env.MYSQL_DATABASE,
      charset: 'utf8mb4',
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      namedPlaceholders: false,
      timezone: 'Z',
    };
    if (process.env.MYSQL_SSL === 'true') {
      config.ssl = { rejectUnauthorized: true };
    }
    pool = mysql.createPool(config);
  }
  return pool;
}

export async function testMysqlConnection(): Promise<boolean> {
  if (!isMysqlConfigured()) return false;
  const p = getMysqlPool();
  const [rows] = await p.execute('SELECT 1 AS ok');
  return Array.isArray(rows) && rows.length > 0;
}

export async function closeMysqlPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
