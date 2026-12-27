import { type DatabaseConfig, databaseConfig } from '@libs/config';
import {
  Global,
  Inject,
  Logger,
  Module,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './database.constant';
import { DatabaseService } from './database.service';

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [databaseConfig.KEY],
      useFactory: (config: DatabaseConfig): Pool => {
        const logger = new Logger(DatabaseModule.name);
        const pool = new Pool({
          connectionString: config.url,
          max: config.poolMax,
          idleTimeoutMillis: config.idleTimeoutMs,
          connectionTimeoutMillis: config.connectionTimeoutMs,
        });

        pool.on('error', (error) => {
          logger.error('Unexpected error on idle PostgreSQL pool client', error.stack);
        });

        return pool;
      },
    },
    DatabaseService,
  ],
  exports: [PG_POOL, DatabaseService],
})
export class DatabaseModule implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly databaseService: DatabaseService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.databaseService.ping();
    this.logger.log('PostgreSQL connected successfully');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
    this.logger.log('PostgreSQL connection pool closed gracefully');
  }
}
