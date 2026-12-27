import { CacheService, DatabaseService, QueueService } from '@libs/infrastructure';
import { Injectable } from '@nestjs/common';
import type { ComponentHealthStatus, HealthCheckResult } from './health.type';

@Injectable()
export class HealthService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly cacheService: CacheService,
    private readonly queueService: QueueService,
  ) {}

  async check(serviceName: string): Promise<HealthCheckResult> {
    const [database, redis, rabbitmq] = await Promise.all([
      this.probeComponent(() => this.databaseService.ping()),
      this.probeComponent(() => this.cacheService.ping()),
      this.probeComponent(() => this.queueService.ping()),
    ]);

    const status = database === 'up' && redis === 'up' && rabbitmq === 'up' ? 'ok' : 'degraded';

    return {
      status,
      service: serviceName,
      timestamp: new Date().toISOString(),
      checks: {
        database,
        redis,
        rabbitmq,
      },
    };
  }

  private async probeComponent(probe: () => Promise<boolean>): Promise<ComponentHealthStatus> {
    try {
      const isHealthy = await probe();
      return isHealthy ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}
