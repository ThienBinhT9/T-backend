import { ClsStore } from 'nestjs-cls';
import type { SupportedLocale } from '../i18n/i18n.constant';

export const CLS_KEYS = {
  CORRELATION_ID: 'correlationId',
  LOCALE: 'locale',
} as const;

export interface AppClsStore extends ClsStore {
  [CLS_KEYS.CORRELATION_ID]?: string;
  [CLS_KEYS.LOCALE]?: SupportedLocale;
}

export interface AsyncContextEnvelope<TPayload> {
  readonly correlationId: string;
  readonly locale: SupportedLocale;
  readonly payload: TPayload;
}

export interface CreateAsyncContextOptions {
  readonly correlationId?: string;
  readonly locale?: SupportedLocale;
}
