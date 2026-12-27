import { randomUUID } from 'node:crypto';
import { ClsService, ClsServiceManager } from 'nestjs-cls';
import { ensureSupportedLocale } from '../i18n/i18n.util';
import {
  type AppClsStore,
  type AsyncContextEnvelope,
  CLS_KEYS,
  type CreateAsyncContextOptions,
} from './cls.store';

export function createAsyncContextEnvelope<TPayload>(
  payload: TPayload,
  options?: CreateAsyncContextOptions,
): AsyncContextEnvelope<TPayload> {
  const cls = ClsServiceManager.getClsService<AppClsStore>();
  const correlationId =
    options?.correlationId?.trim() || cls?.get(CLS_KEYS.CORRELATION_ID)?.trim() || randomUUID();
  const locale = ensureSupportedLocale(options?.locale ?? cls?.get(CLS_KEYS.LOCALE));

  return {
    correlationId,
    locale,
    payload,
  };
}

export function runWithAsyncContext<TResult>(
  cls: ClsService<AppClsStore>,
  context: {
    readonly correlationId?: string | null;
    readonly locale?: unknown;
  },
  handler: () => Promise<TResult> | TResult,
): Promise<TResult> {
  return cls.run(async () => {
    const correlationId = context.correlationId?.trim() || randomUUID();
    const locale = ensureSupportedLocale(context.locale);

    cls.set(CLS_KEYS.CORRELATION_ID, correlationId);
    cls.set(CLS_KEYS.LOCALE, locale);

    return await handler();
  });
}
