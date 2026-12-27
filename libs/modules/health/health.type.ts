export type ComponentHealthStatus = 'up' | 'down';

export type OverallHealthStatus = 'ok' | 'degraded';

export interface HealthCheckResult {
  readonly status: OverallHealthStatus;
  readonly service: string;
  readonly timestamp: string;
  readonly checks: {
    readonly database: ComponentHealthStatus;
    readonly redis: ComponentHealthStatus;
    readonly rabbitmq: ComponentHealthStatus;
  };
}
