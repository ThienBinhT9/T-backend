import type { SupportedLocale } from './i18n.constant';

export type I18nInterpolationArgs = Record<string, string | number | boolean>;

export interface TranslateOptions {
  readonly locale?: SupportedLocale;
  readonly args?: I18nInterpolationArgs;
  readonly defaultValue?: string;
}

export type TranslateFn = (key: string, options?: TranslateOptions) => string;
export type LocaleResourceBundle = Record<string, unknown>;
export type LocaleResourceMap = Partial<Record<SupportedLocale, LocaleResourceBundle>>;
