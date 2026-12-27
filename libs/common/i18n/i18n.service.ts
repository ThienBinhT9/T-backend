import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { type Resource, type ResourceLanguage, createInstance } from 'i18next';
import { ClsService } from 'nestjs-cls';
import { type AppClsStore, CLS_KEYS } from '../cls/cls.store';
import {
  DEFAULT_LOCALE,
  I18N_NAMESPACES,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './i18n.constant';
import type { LocaleResourceBundle, LocaleResourceMap, TranslateOptions } from './i18n.type';
import { ensureSupportedLocale } from './i18n.util';

const CORE_LOCALES_DIR = join(__dirname, 'locales');
const CORE_NAMESPACES = Object.values(I18N_NAMESPACES);

function loadJsonResourceFile(filePath: string): LocaleResourceBundle {
  const rawContent = readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(rawContent) as unknown;

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid i18n JSON resource bundle at "${filePath}": expected a JSON object.`);
  }

  return parsed as LocaleResourceBundle;
}

function loadCoreResources(): Resource {
  const resources: Resource = {};

  for (const locale of SUPPORTED_LOCALES) {
    const localeNamespaces: ResourceLanguage = {};
    for (const namespace of CORE_NAMESPACES) {
      localeNamespaces[namespace] = loadJsonResourceFile(
        join(CORE_LOCALES_DIR, locale, `${namespace}.json`),
      );
    }
    resources[locale] = localeNamespaces;
  }

  return resources;
}

const coreI18n = createInstance();

void coreI18n.init({
  initAsync: false,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  defaultNS: I18N_NAMESPACES.COMMON,
  ns: [...CORE_NAMESPACES],
  resources: loadCoreResources(),
  interpolation: {
    escapeValue: false,
  },
  returnNull: false,
  returnEmptyString: false,
});

export function registerLocaleNamespace(
  namespace: string,
  localesDirOrResources: string | LocaleResourceMap,
): void {
  const normalizedNamespace = namespace.trim();
  if (!normalizedNamespace) {
    throw new Error('i18n namespace must be a non-empty string.');
  }

  if (typeof localesDirOrResources === 'string') {
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = loadJsonResourceFile(join(localesDirOrResources, `${locale}.json`));
      coreI18n.addResourceBundle(locale, normalizedNamespace, bundle, true, true);
    }
    return;
  }

  for (const locale of SUPPORTED_LOCALES) {
    const bundle = localesDirOrResources[locale];
    if (bundle) {
      coreI18n.addResourceBundle(locale, normalizedNamespace, bundle, true, true);
    }
  }
}

export function translateWithCoreI18n(key: string, options?: TranslateOptions): string {
  const resolvedLocale = ensureSupportedLocale(options?.locale);
  const interpolationArgs = options?.args;
  const countArg =
    typeof interpolationArgs?.count === 'number' ? { count: interpolationArgs.count } : {};

  return coreI18n.t(key, {
    ...(interpolationArgs ? { replace: interpolationArgs } : {}),
    ...countArg,
    ...(options?.defaultValue !== undefined ? { defaultValue: options.defaultValue } : {}),
    lng: resolvedLocale,
    returnObjects: false,
    returnDetails: false,
  });
}

export function hasCoreI18nKey(key: string, locale?: SupportedLocale): boolean {
  return coreI18n.exists(key, {
    lng: ensureSupportedLocale(locale),
  });
}

@Injectable()
export class I18nService {
  constructor(private readonly cls: ClsService<AppClsStore>) {}

  getLocale(): SupportedLocale {
    return ensureSupportedLocale(this.cls.get(CLS_KEYS.LOCALE));
  }

  t(key: string, options?: TranslateOptions): string {
    const locale = options?.locale ?? this.getLocale();
    return translateWithCoreI18n(key, {
      ...options,
      locale,
    });
  }

  exists(key: string, locale?: SupportedLocale): boolean {
    return hasCoreI18nKey(key, locale ?? this.getLocale());
  }
}
