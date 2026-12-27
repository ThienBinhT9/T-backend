#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const pools = new Map();

function parseDatabaseUrlFromEnvFile(targetEnv) {
  const fileName = targetEnv === 'test' ? '.env.test' : '.env.development';
  const filePath = path.join(REPO_ROOT, fileName);

  if (!existsSync(filePath)) {
    throw new Error(`Không tìm thấy file cấu hình ${fileName} tại ${REPO_ROOT}`);
  }

  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === 'DATABASE_URL') {
      const rawVal = trimmed.slice(eqIdx + 1).trim();
      return rawVal.replace(/^['"]|['"]$/g, '');
    }
  }

  throw new Error(`Không tìm thấy biến DATABASE_URL trong ${fileName}`);
}

function getPool(database = 'dev') {
  const target = database === 'test' ? 'test' : 'dev';
  let pool = pools.get(target);
  if (!pool) {
    const connectionString = parseDatabaseUrlFromEnvFile(target);
    pool = new Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 3000,
    });
    pool.on('error', (err) => {
      process.stderr.write(`[trendify-postgres-mcp] Idle pool error: ${err.message}\n`);
    });
    pools.set(target, pool);
  }
  return pool;
}

async function runInReadOnlyTx(database, callback) {
  const pool = getPool(database);
  let client;
  try {
    client = await pool.connect();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Không thể kết nối PostgreSQL (${database}). Hãy đảm bảo Docker Desktop đang chạy ("yarn docker:up"). Chi tiết: ${msg}`,
    );
  }

  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    return await callback(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

const MUTATING_SQL_REGEX =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY|CALL|DO|VACUUM|REINDEX|CLUSTER|LOCK)\b/i;

const TOOLS = [
  {
    name: 'pg_list_tables',
    description:
      'List all PostgreSQL tables in the public schema of trendify_dev or trendify_test with estimated row counts and disk size.',
    inputSchema: {
      type: 'object',
      properties: {
        database: {
          type: 'string',
          enum: ['dev', 'test'],
          description: 'Target local database: "dev" (trendify_dev, default) or "test" (trendify_test).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'pg_describe_table',
    description:
      'Inspect exact columns, data types, nullability, defaults, constraints, and indexes of a PostgreSQL table in public schema.',
    inputSchema: {
      type: 'object',
      properties: {
        table: {
          type: 'string',
          description: 'Table name in public schema (e.g. "users").',
        },
        database: {
          type: 'string',
          enum: ['dev', 'test'],
          description: 'Target local database: "dev" (default) or "test".',
        },
      },
      required: ['table'],
      additionalProperties: false,
    },
  },
  {
    name: 'pg_explain_or_select',
    description:
      'Execute a strictly READ-ONLY SELECT or EXPLAIN (ANALYZE, BUFFERS) query against local PostgreSQL inside a READ ONLY transaction.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description: 'A single SELECT, WITH ... SELECT, or EXPLAIN SELECT query.',
        },
        database: {
          type: 'string',
          enum: ['dev', 'test'],
          description: 'Target local database: "dev" (default) or "test".',
        },
        maxRows: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum rows to return (default: 50, max: 200).',
        },
      },
      required: ['sql'],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  const database = args.database === 'test' ? 'test' : 'dev';

  if (name === 'pg_list_tables') {
    return runInReadOnlyTx(database, async (client) => {
      const res = await client.query(`
        SELECT
          c.relname AS table_name,
          GREATEST(c.reltuples::bigint, 0) AS estimated_rows,
          pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
        ORDER BY c.relname;
      `);
      return { database: `trendify_${database}`, tables: res.rows };
    });
  }

  if (name === 'pg_describe_table') {
    const tableName = String(args.table ?? '').trim();
    if (!tableName) {
      throw new Error('Tham số "table" không được để trống.');
    }

    return runInReadOnlyTx(database, async (client) => {
      const [columnsRes, indexesRes, constraintsRes] = await Promise.all([
        client.query(
          `SELECT column_name, data_type, udt_name, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
           ORDER BY ordinal_position`,
          [tableName],
        ),
        client.query(
          `SELECT indexname, indexdef
           FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = $1
           ORDER BY indexname`,
          [tableName],
        ),
        client.query(
          `SELECT con.conname AS constraint_name,
                  con.contype AS constraint_type,
                  pg_get_constraintdef(con.oid) AS definition
           FROM pg_constraint con
           JOIN pg_class rel ON rel.oid = con.conrelid
           JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
           WHERE nsp.nspname = 'public' AND rel.relname = $1
           ORDER BY con.conname`,
          [tableName],
        ),
      ]);

      return {
        database: `trendify_${database}`,
        table: tableName,
        columns: columnsRes.rows,
        indexes: indexesRes.rows,
        constraints: constraintsRes.rows,
      };
    });
  }

  if (name === 'pg_explain_or_select') {
    const rawSql = String(args.sql ?? '').trim();
    if (!/^(SELECT|WITH|EXPLAIN)\b/i.test(rawSql)) {
      throw new Error('Chỉ cho phép câu lệnh bắt đầu bằng SELECT, WITH hoặc EXPLAIN.');
    }
    if (MUTATING_SQL_REGEX.test(rawSql)) {
      throw new Error(
        'Câu lệnh chứa từ khóa thay đổi dữ liệu/cấu trúc bị cấm trên cổng Read-Only MCP.',
      );
    }

    const maxRows = Math.min(Math.max(Number(args.maxRows) || 50, 1), 200);

    return runInReadOnlyTx(database, async (client) => {
      const res = await client.query(rawSql);
      const totalRows = Array.isArray(res.rows) ? res.rows.length : 0;
      const rows = Array.isArray(res.rows) ? res.rows.slice(0, maxRows) : [];
      return {
        database: `trendify_${database}`,
        rowCount: totalRows,
        truncated: totalRows > maxRows,
        rows,
      };
    });
  }

  throw new Error(`Không tồn tại công cụ MCP tên "${name}"`);
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') {
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const { id, method, params } = msg;

  // Notifications (VD: notifications/initialized) không có id và không cần phản hồi
  if (!hasId) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? '2025-03-26',
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'trendify-postgres-readonly',
            version: '1.0.0',
          },
        },
      });
      return;
    }

    if (method === 'ping') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === 'tools/call') {
      try {
        const data = await handleToolCall(params?.name, params?.arguments);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          },
        });
      } catch (toolError) {
        const errText = toolError instanceof Error ? toolError.message : String(toolError);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: errText }],
            isError: true,
          },
        });
      }
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${String(method)}`,
      },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : 'Internal MCP error',
      },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  try {
    const parsed = JSON.parse(trimmed);
    void handleRpcMessage(parsed);
  } catch {
    sendJsonRpc({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
  }
});

rl.on('close', async () => {
  await Promise.all([...pools.values()].map((p) => p.end().catch(() => undefined)));
  process.exit(0);
});
