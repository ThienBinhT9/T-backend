import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  COMMON_ERROR_CODES,
  DEFAULT_LOCALE,
  type DomainErrorDefinition,
  ERROR_CATEGORIES,
  type LocaleResourceBundle,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '@libs/common';

const PLURAL_SUFFIX_REGEX = /^(.+)_(zero|one|two|few|many|other)$/;
const PLACEHOLDER_REGEX = /\{\{\s*([^},\s]+)(?:,[^}]*)?\s*\}\}/g;
const VALID_ERROR_CATEGORIES = new Set<string>(Object.values(ERROR_CATEGORIES));

type NamespaceLocaleBundles = Record<string, Partial<Record<SupportedLocale, unknown>>>;

interface AuditParityInput {
  readonly namespaces: NamespaceLocaleBundles;
  readonly commonErrorCodes?: readonly string[];
  readonly domainErrorDefinitions?: ReadonlyArray<{
    readonly source: string;
    readonly definition: DomainErrorDefinition;
  }>;
}

interface LeafEntry {
  readonly rawPath: string;
  readonly value: string;
  readonly placeholders: string[];
}

interface CanonicalKeyInfo {
  readonly canonicalKey: string;
  readonly placeholderSets: string[][];
}

function extractPlaceholders(template: string): string[] {
  const vars = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER_REGEX)) {
    if (match[1]) {
      vars.add(match[1]);
    }
  }
  return Array.from(vars).sort();
}

function flattenAndValidateBundle(
  node: unknown,
  namespace: string,
  locale: SupportedLocale,
  violations: string[],
  prefix = '',
): LeafEntry[] {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    violations.push(
      `[${namespace}/${locale}] Gốc hoặc nhánh "${prefix || '<root>'}" phải là JSON object hợp lệ.`,
    );
    return [];
  }

  const entries = Object.entries(node as Record<string, unknown>);
  if (entries.length === 0) {
    violations.push(
      `[${namespace}/${locale}] Object rỗng không chứa khóa dịch tại "${prefix || '<root>'}".`,
    );
    return [];
  }

  const leaves: LeafEntry[] = [];

  for (const [key, value] of entries) {
    const currentPath = prefix ? `${prefix}.${key}` : key;

    if (typeof value === 'string') {
      if (value.trim().length === 0) {
        violations.push(`[${namespace}/${locale}] Giá trị chuỗi rỗng tại khóa "${currentPath}".`);
      }
      leaves.push({
        rawPath: currentPath,
        value,
        placeholders: extractPlaceholders(value),
      });
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      leaves.push(...flattenAndValidateBundle(value, namespace, locale, violations, currentPath));
    } else {
      violations.push(
        `[${namespace}/${locale}] Giá trị lá tại "${currentPath}" phải là string (nhận được: ${typeof value}).`,
      );
    }
  }

  return leaves;
}

function buildCanonicalMap(
  leaves: LeafEntry[],
  namespace: string,
  locale: SupportedLocale,
  violations: string[],
): {
  readonly canonicalMap: Map<string, CanonicalKeyInfo>;
  readonly exactKeys: Set<string>;
} {
  const expectedPluralCategories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  const expectedCategorySet = new Set<string>(expectedPluralCategories);

  const exactKeys = new Set<string>();
  const pluralGroups = new Map<string, Map<string, LeafEntry>>();
  const canonicalMap = new Map<string, CanonicalKeyInfo>();

  for (const leaf of leaves) {
    exactKeys.add(leaf.rawPath);
    const pluralMatch = PLURAL_SUFFIX_REGEX.exec(leaf.rawPath);

    if (pluralMatch) {
      const [, baseKey, category] = pluralMatch;
      if (!expectedCategorySet.has(category)) {
        violations.push(
          `[${namespace}/${locale}] Hậu tố số nhiều "_${category}" tại "${leaf.rawPath}" không hợp lệ cho ngôn ngữ "${locale}" (chỉ chấp nhận: ${expectedPluralCategories.join(', ')}).`,
        );
      }

      const group = pluralGroups.get(baseKey) ?? new Map<string, LeafEntry>();
      group.set(category, leaf);
      pluralGroups.set(baseKey, group);
    } else {
      canonicalMap.set(leaf.rawPath, {
        canonicalKey: leaf.rawPath,
        placeholderSets: [leaf.placeholders],
      });
    }
  }

  for (const [baseKey, forms] of pluralGroups.entries()) {
    if (canonicalMap.has(baseKey)) {
      violations.push(
        `[${namespace}/${locale}] Xung đột khóa trùng lặp giữa khóa đơn "${baseKey}" và nhóm số nhiều "${baseKey}_*".`,
      );
    }

    for (const requiredCategory of expectedPluralCategories) {
      if (!forms.has(requiredCategory)) {
        violations.push(
          `[${namespace}/${locale}] Khóa số nhiều "${baseKey}" thiếu biến thể bắt buộc "${baseKey}_${requiredCategory}" theo Intl.PluralRules("${locale}").`,
        );
      }
    }

    canonicalMap.set(baseKey, {
      canonicalKey: baseKey,
      placeholderSets: Array.from(forms.values()).map((item) => item.placeholders),
    });
  }

  return { canonicalMap, exactKeys };
}

function hasKeyInParsedBundle(
  keyWithNs: string,
  parsedIndex: Map<
    string,
    Map<SupportedLocale, { exactKeys: Set<string>; canonicalKeys: Set<string> }>
  >,
  locale: SupportedLocale,
): boolean {
  const separatorIdx = keyWithNs.indexOf(':');
  const namespace = separatorIdx === -1 ? 'common' : keyWithNs.slice(0, separatorIdx);
  const keyPath = separatorIdx === -1 ? keyWithNs : keyWithNs.slice(separatorIdx + 1);

  const nsLocaleMap = parsedIndex.get(namespace)?.get(locale);
  if (!nsLocaleMap) {
    return false;
  }

  return nsLocaleMap.exactKeys.has(keyPath) || nsLocaleMap.canonicalKeys.has(keyPath);
}

function auditI18nParity(input: AuditParityInput): string[] {
  const violations: string[] = [];
  const parsedIndex = new Map<
    string,
    Map<SupportedLocale, { exactKeys: Set<string>; canonicalKeys: Set<string> }>
  >();

  for (const [namespace, localeBundles] of Object.entries(input.namespaces)) {
    const perLocaleCanonical = new Map<SupportedLocale, Map<string, CanonicalKeyInfo>>();
    const localeLookup = new Map<
      SupportedLocale,
      { exactKeys: Set<string>; canonicalKeys: Set<string> }
    >();

    for (const locale of SUPPORTED_LOCALES) {
      if (!(locale in localeBundles) || localeBundles[locale] === undefined) {
        violations.push(
          `[${namespace}] Thiếu tệp hoặc bundle từ điển đối ứng cho ngôn ngữ "${locale}".`,
        );
        continue;
      }

      const leaves = flattenAndValidateBundle(localeBundles[locale], namespace, locale, violations);
      const { canonicalMap, exactKeys } = buildCanonicalMap(leaves, namespace, locale, violations);

      perLocaleCanonical.set(locale, canonicalMap);
      localeLookup.set(locale, {
        exactKeys,
        canonicalKeys: new Set(canonicalMap.keys()),
      });
    }

    parsedIndex.set(namespace, localeLookup);

    const baselineMap = perLocaleCanonical.get(DEFAULT_LOCALE);
    if (!baselineMap) {
      continue;
    }

    for (const locale of SUPPORTED_LOCALES) {
      if (locale === DEFAULT_LOCALE) {
        continue;
      }

      const targetMap = perLocaleCanonical.get(locale);
      if (!targetMap) {
        continue;
      }

      for (const [canonicalKey, baseInfo] of baselineMap.entries()) {
        const targetInfo = targetMap.get(canonicalKey);
        if (!targetInfo) {
          violations.push(
            `[${namespace}/${locale}] Thiếu khóa dịch "${canonicalKey}" (có trong "${DEFAULT_LOCALE}").`,
          );
          continue;
        }

        const expectedPlaceholders = baseInfo.placeholderSets[0] ?? [];
        for (const actualPlaceholders of targetInfo.placeholderSets) {
          if (actualPlaceholders.join(',') !== expectedPlaceholders.join(',')) {
            violations.push(
              `[${namespace}/${locale}] Lệch biến nội suy {{...}} tại "${canonicalKey}": "${DEFAULT_LOCALE}" có [${expectedPlaceholders.join(', ')}] nhưng "${locale}" có [${actualPlaceholders.join(', ')}].`,
            );
          }
        }
      }

      for (const canonicalKey of targetMap.keys()) {
        if (!baselineMap.has(canonicalKey)) {
          violations.push(
            `[${namespace}/${locale}] Dư khóa dịch "${canonicalKey}" không tồn tại trong bản gốc "${DEFAULT_LOCALE}".`,
          );
        }
      }
    }
  }

  for (const code of input.commonErrorCodes ?? []) {
    const expectedKey = `common:errors.${code}`;
    for (const locale of SUPPORTED_LOCALES) {
      if (!hasKeyInParsedBundle(expectedKey, parsedIndex, locale)) {
        violations.push(
          `[COMMON_ERROR_CODES] Mã lỗi "${code}" thiếu khóa từ điển "${expectedKey}" ở ngôn ngữ "${locale}".`,
        );
      }
    }
  }

  for (const { source, definition } of input.domainErrorDefinitions ?? []) {
    const i18nKey = definition.i18nKey?.trim();
    if (!i18nKey) {
      violations.push(`[${source}] Mã lỗi "${definition.code}" không khai báo i18nKey hợp lệ.`);
      continue;
    }

    for (const locale of SUPPORTED_LOCALES) {
      if (!hasKeyInParsedBundle(i18nKey, parsedIndex, locale)) {
        violations.push(
          `[${source}] Mã lỗi "${definition.code}" trỏ tới i18nKey mồ côi "${i18nKey}" chưa tồn tại ở ngôn ngữ "${locale}".`,
        );
      }
    }
  }

  return violations;
}

function collectErrorFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }

  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectErrorFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.error.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

function isDomainErrorDefinition(candidate: unknown): candidate is DomainErrorDefinition {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return false;
  }

  const record = candidate as Record<string, unknown>;
  return (
    typeof record.code === 'string' &&
    typeof record.category === 'string' &&
    VALID_ERROR_CATEGORIES.has(record.category) &&
    typeof record.i18nKey === 'string'
  );
}

function extractDomainErrorsFromExports(
  moduleExports: Record<string, unknown>,
  source: string,
): Array<{ source: string; definition: DomainErrorDefinition }> {
  const collected: Array<{ source: string; definition: DomainErrorDefinition }> = [];

  const visit = (value: unknown, depth: number): void => {
    if (depth > 3 || value === null || typeof value !== 'object') {
      return;
    }

    if (isDomainErrorDefinition(value)) {
      collected.push({ source, definition: value });
      return;
    }

    if (!Array.isArray(value)) {
      for (const nested of Object.values(value)) {
        visit(nested, depth + 1);
      }
    }
  };

  visit(moduleExports, 0);
  return collected;
}

describe('CI Translation Parity Gate — Từ Điển JSON & Mã Lỗi Nghiệp Vụ (Pure Unit)', () => {
  const repoRoot = resolve(__dirname, '../../..');
  const coreLocalesDir = join(repoRoot, 'libs/common/i18n/locales');
  const modulesRootDir = join(repoRoot, 'libs/modules');

  it('kiểm toán toàn bộ tệp từ điển thật trong libs/common & libs/modules và mã lỗi COMMON_ERROR_CODES / *.error.ts đạt chuẩn 100%', async () => {
    const namespaces: NamespaceLocaleBundles = {};

    // 1. Quét toàn bộ namespace nền tại libs/common/i18n/locales/<locale>/*.json
    const coreNamespaceNames = new Set<string>();
    for (const locale of SUPPORTED_LOCALES) {
      const localeDir = join(coreLocalesDir, locale);
      if (existsSync(localeDir)) {
        for (const file of readdirSync(localeDir)) {
          if (file.endsWith('.json')) {
            coreNamespaceNames.add(file.slice(0, -'.json'.length));
          }
        }
      }
    }

    expect(coreNamespaceNames.size).toBeGreaterThanOrEqual(2);

    for (const ns of coreNamespaceNames) {
      const localeMap: Partial<Record<SupportedLocale, LocaleResourceBundle>> = {};
      for (const locale of SUPPORTED_LOCALES) {
        const filePath = join(coreLocalesDir, locale, `${ns}.json`);
        if (existsSync(filePath)) {
          localeMap[locale] = JSON.parse(readFileSync(filePath, 'utf8')) as LocaleResourceBundle;
        }
      }
      namespaces[ns] = localeMap;
    }

    // 2. Quét động mọi thư mục libs/modules/<domain>/locales/<locale>.json (nếu module có từ điển)
    if (existsSync(modulesRootDir)) {
      for (const entry of readdirSync(modulesRootDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          continue;
        }
        const moduleLocalesDir = join(modulesRootDir, entry.name, 'locales');
        if (!existsSync(moduleLocalesDir)) {
          continue;
        }

        const localeMap: Partial<Record<SupportedLocale, LocaleResourceBundle>> = {};
        for (const locale of SUPPORTED_LOCALES) {
          const filePath = join(moduleLocalesDir, `${locale}.json`);
          if (existsSync(filePath)) {
            localeMap[locale] = JSON.parse(readFileSync(filePath, 'utf8')) as LocaleResourceBundle;
          }
        }
        namespaces[entry.name] = localeMap;
      }
    }

    // 3. Quét động mọi tệp libs/modules/**/*.error.ts để chặn i18nKey mồ côi
    const errorFiles = collectErrorFiles(modulesRootDir);
    const domainErrorDefinitions: Array<{ source: string; definition: DomainErrorDefinition }> = [];

    for (const errorFile of errorFiles) {
      const exportedModule = (await import(errorFile)) as Record<string, unknown>;
      domainErrorDefinitions.push(...extractDomainErrorsFromExports(exportedModule, errorFile));
    }

    const violations = auditI18nParity({
      namespaces,
      commonErrorCodes: Object.values(COMMON_ERROR_CODES),
      domainErrorDefinitions,
    });

    expect(violations).toEqual([]);
  });

  describe('Self-Test của Bộ Kiểm Toán Parity Gate', () => {
    it('chấp nhận hậu tố số nhiều JSON v4 đối xứng hợp lệ theo Intl.PluralRules (kể cả vi dùng _other hoặc khóa gốc đơn, en dùng _one/_other)', () => {
      const violations = auditI18nParity({
        namespaces: {
          cart: {
            vi: {
              summary: {
                itemCount_other: 'Giỏ hàng có {{count}} sản phẩm',
                voucherCount: 'Áp dụng {{count}} mã giảm giá',
              },
            },
            en: {
              summary: {
                itemCount_one: 'Cart has {{count}} item',
                itemCount_other: 'Cart has {{count}} items',
                voucherCount_one: 'Applied {{count}} voucher',
                voucherCount_other: 'Applied {{count}} vouchers',
              },
            },
          },
        },
      });

      expect(violations).toEqual([]);
    });

    it('bắt ĐỎ chính xác khi thiếu tệp ngôn ngữ hoặc thiếu khóa lá ở bản dịch en (kể cả thiếu biến thể số nhiều _other)', () => {
      const missingKeyViolations = auditI18nParity({
        namespaces: {
          iam: {
            vi: {
              errors: {
                locked: 'Tài khoản bị khóa',
                expired: 'Phiên đăng nhập hết hạn',
              },
            },
            en: {
              errors: {
                locked: 'Account is locked',
              },
            },
          },
          order: {
            vi: {
              paid: 'Đã thanh toán',
            },
          },
        },
      });

      expect(missingKeyViolations).toEqual(
        expect.arrayContaining([
          expect.stringContaining('[iam/en] Thiếu khóa dịch "errors.expired"'),
          expect.stringContaining(
            '[order] Thiếu tệp hoặc bundle từ điển đối ứng cho ngôn ngữ "en"',
          ),
        ]),
      );

      const incompletePluralViolations = auditI18nParity({
        namespaces: {
          cart: {
            vi: {
              itemCount_other: '{{count}} sản phẩm',
            },
            en: {
              itemCount_one: '{{count}} item',
            },
          },
        },
      });

      expect(incompletePluralViolations).toEqual(
        expect.arrayContaining([
          expect.stringContaining('thiếu biến thể bắt buộc "itemCount_other"'),
        ]),
      );
    });

    it('bắt ĐỎ chính xác khi bản dịch chứa chuỗi rỗng toàn khoảng trắng hoặc lệch biến nội suy {{...}}', () => {
      const violations = auditI18nParity({
        namespaces: {
          validation: {
            vi: {
              required: 'Trường bắt buộc',
              minLen: 'Tối thiểu {{minimum}} ký tự cho {{field}}',
            },
            en: {
              required: '   ',
              minLen: 'At least {{min}} characters for {{field}}',
            },
          },
        },
      });

      expect(violations).toEqual(
        expect.arrayContaining([
          expect.stringContaining('[validation/en] Giá trị chuỗi rỗng tại khóa "required"'),
          expect.stringContaining('[validation/en] Lệch biến nội suy {{...}} tại "minLen"'),
        ]),
      );
    });

    it('bắt ĐỎ chính xác khi DomainErrorDefinition trỏ tới i18nKey mồ côi chưa khai báo trong JSON', () => {
      const violations = auditI18nParity({
        namespaces: {
          voucher: {
            vi: {
              errors: {
                expired: 'Mã giảm giá đã hết hạn',
              },
            },
            en: {
              errors: {
                expired: 'Voucher has expired',
              },
            },
          },
        },
        domainErrorDefinitions: [
          {
            source: 'voucher.error.ts',
            definition: {
              code: 'VOUCHER_GHOST_ERROR',
              category: ERROR_CATEGORIES.NOT_FOUND,
              i18nKey: 'voucher:errors.notFoundInJson',
            },
          },
        ],
      });

      expect(violations).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            '[voucher.error.ts] Mã lỗi "VOUCHER_GHOST_ERROR" trỏ tới i18nKey mồ côi "voucher:errors.notFoundInJson"',
          ),
        ]),
      );
    });
  });
});
