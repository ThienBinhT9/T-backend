import { HTTP_HEADERS } from '../http/http.constant';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type SupportedLocale } from './i18n.constant';

const MAX_ACCEPT_LANGUAGE_LENGTH = 1024;
const MAX_ACCEPT_LANGUAGE_TAGS = 32;
const Q_VALUE_PATTERN = /^\d+(?:\.\d+)?$/;
const SUPPORTED_LOCALE_SET: ReadonlySet<string> = new Set<string>(SUPPORTED_LOCALES);

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && SUPPORTED_LOCALE_SET.has(value);
}

export function normalizeLocaleTag(rawTag?: string | null): SupportedLocale | undefined {
  if (typeof rawTag !== 'string') {
    return undefined;
  }

  const trimmed = rawTag.trim();
  if (!trimmed) {
    return undefined;
  }

  const canonical = trimmed.replaceAll('_', '-').toLowerCase();
  const [primarySubtag] = canonical.split('-');

  return isSupportedLocale(primarySubtag) ? primarySubtag : undefined;
}

export function ensureSupportedLocale(value: unknown): SupportedLocale {
  return normalizeLocaleTag(typeof value === 'string' ? value : undefined) ?? DEFAULT_LOCALE;
}

export function parseAcceptLanguage(headerValue?: string | string[]): SupportedLocale | undefined {
  if (headerValue === undefined) {
    return undefined;
  }

  const rawHeader = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  if (typeof rawHeader !== 'string') {
    return undefined;
  }

  let boundedRaw = rawHeader;
  if (rawHeader.length > MAX_ACCEPT_LANGUAGE_LENGTH) {
    const window = rawHeader.slice(0, MAX_ACCEPT_LANGUAGE_LENGTH);
    if (rawHeader[MAX_ACCEPT_LANGUAGE_LENGTH] === ',') {
      boundedRaw = window;
    } else {
      const lastCommaIndex = window.lastIndexOf(',');
      if (lastCommaIndex === -1) {
        return undefined;
      }
      boundedRaw = window.slice(0, lastCommaIndex);
    }
  }

  const bounded = boundedRaw.trim();
  if (!bounded) {
    return undefined;
  }

  const entries = bounded.split(',').slice(0, MAX_ACCEPT_LANGUAGE_TAGS);
  let bestLocale: SupportedLocale | undefined;
  let bestWeight = -1;

  for (const entry of entries) {
    const trimmedEntry = entry.trim();
    if (!trimmedEntry) {
      continue;
    }

    const [rawLanguageRange, ...params] = trimmedEntry.split(';');
    let weight = 1;
    let seenQ = false;
    let invalidEntry = false;

    for (const rawParam of params) {
      const param = rawParam.trim();
      if (!param) {
        invalidEntry = true;
        break;
      }

      const eqIndex = param.indexOf('=');
      if (eqIndex === -1) {
        invalidEntry = true;
        break;
      }

      const paramName = param.slice(0, eqIndex).trim().toLowerCase();
      if (paramName !== 'q' || seenQ) {
        invalidEntry = true;
        break;
      }

      seenQ = true;
      const rawWeight = param.slice(eqIndex + 1).trim();
      if (!Q_VALUE_PATTERN.test(rawWeight)) {
        invalidEntry = true;
        break;
      }
      weight = Number(rawWeight);
    }

    if (invalidEntry || Number.isNaN(weight) || weight <= 0 || weight > 1) {
      continue;
    }

    const locale = normalizeLocaleTag(rawLanguageRange);
    if (!locale) {
      continue;
    }

    if (weight > bestWeight) {
      bestWeight = weight;
      bestLocale = locale;
    }
  }

  return bestLocale;
}

export function resolveLocaleFromHeaders(
  headers?: Record<string, string | string[] | undefined>,
): SupportedLocale {
  const rawExplicitLocale = headers?.[HTTP_HEADERS.LOCALE];
  const explicitCandidate = Array.isArray(rawExplicitLocale)
    ? rawExplicitLocale[0]
    : rawExplicitLocale;
  const explicitLocale = normalizeLocaleTag(explicitCandidate);
  if (explicitLocale) {
    return explicitLocale;
  }

  const negotiatedLocale = parseAcceptLanguage(headers?.[HTTP_HEADERS.ACCEPT_LANGUAGE]);
  return negotiatedLocale ?? DEFAULT_LOCALE;
}
