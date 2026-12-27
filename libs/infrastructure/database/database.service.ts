import { ClsService } from '@libs/common';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type NodePgDatabase, drizzle } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';
import { DATABASE_TX_CLS_KEY, PG_POOL } from './database.constant';
import * as schema from './schema';

export type DatabaseSchema = typeof schema;
export type DrizzleClient = NodePgDatabase<DatabaseSchema>;

@Injectable()
export class DatabaseService {
  private readonly client: DrizzleClient;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly cls: ClsService,
  ) {
    this.client = drizzle({
      client: this.pool,
      schema,
      casing: 'snake_case',
    });
  }

  get db(): DrizzleClient {
    return this.cls.get(DATABASE_TX_CLS_KEY) ?? this.client;
  }

  async transaction<TResult>(
    callback: (tx: DrizzleClient) => Promise<TResult>,
    config?: PgTransactionConfig,
  ): Promise<TResult> {
    if (!this.cls.isActive()) {
      return this.cls.run(() => this.executeInTransaction(callback, config));
    }

    return this.executeInTransaction(callback, config);
  }

  private async executeInTransaction<TResult>(
    callback: (tx: DrizzleClient) => Promise<TResult>,
    config?: PgTransactionConfig,
  ): Promise<TResult> {
    const activeTx = this.cls.get<DrizzleClient | undefined>(DATABASE_TX_CLS_KEY);
    if (activeTx) {
      return activeTx.transaction(async (nestedTx) =>
        this.runWithTxContext(nestedTx, activeTx, callback),
      );
    }

    return this.client.transaction(
      async (newTx) => this.runWithTxContext(newTx, undefined, callback),
      config,
    );
  }

  private async runWithTxContext<TResult>(
    currentTx: DrizzleClient,
    previousTx: DrizzleClient | undefined,
    callback: (tx: DrizzleClient) => Promise<TResult>,
  ): Promise<TResult> {
    this.cls.set(DATABASE_TX_CLS_KEY, currentTx);

    try {
      return await callback(currentTx);
    } finally {
      this.cls.set(DATABASE_TX_CLS_KEY, previousTx);
    }
  }

  async ping(): Promise<boolean> {
    await this.client.execute(sql`SELECT 1`);
    return true;
  }
}
