import { URL } from 'node:url';
import { ConfigType, registerAs } from '@nestjs/config';

function resolveAmqpVhost(rawUrl: string): string {
  if (!rawUrl) {
    return '/';
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return '/';
    }

    const decoded = decodeURIComponent(parsed.pathname.slice(1));
    return decoded.length === 0 ? '/' : decoded;
  } catch {
    return '/';
  }
}

function resolveEnvNumber(rawValue: string | undefined, fallback: number): number {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return fallback;
  }

  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const rabbitmqConfig = registerAs('rabbitmq', () => {
  const url = process.env.RABBITMQ_URL ?? '';
  return {
    url,
    vhost: resolveAmqpVhost(url),
    connectTimeoutMs: resolveEnvNumber(process.env.RABBITMQ_CONNECT_TIMEOUT_MS, 5000),
    heartbeatSeconds: resolveEnvNumber(process.env.RABBITMQ_HEARTBEAT_SECONDS, 30),
    prefetchCount: resolveEnvNumber(process.env.RABBITMQ_PREFETCH_COUNT, 10),
    publishTimeoutMs: resolveEnvNumber(process.env.RABBITMQ_PUBLISH_TIMEOUT_MS, 5000),
    shutdownTimeoutMs: resolveEnvNumber(process.env.RABBITMQ_SHUTDOWN_TIMEOUT_MS, 10000),
    reconnectInitialDelayMs: resolveEnvNumber(
      process.env.RABBITMQ_RECONNECT_INITIAL_DELAY_MS,
      1000,
    ),
    reconnectMaxDelayMs: resolveEnvNumber(process.env.RABBITMQ_RECONNECT_MAX_DELAY_MS, 30000),
  };
});

export type RabbitmqConfig = ConfigType<typeof rabbitmqConfig>;
