import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  AppClsModule,
  type AppClsStore,
  AppI18nModule,
  COMMON_ERROR_CODES,
  ClsService,
  DEFAULT_LOCALE,
  HTTP_HEADERS,
  I18N_NAMESPACES,
  I18nService,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  ensureSupportedLocale,
  hasCoreI18nKey,
  isSupportedLocale,
  normalizeLocaleTag,
  parseAcceptLanguage,
  registerLocaleNamespace,
  resolveLocaleFromHeaders,
  runWithAsyncContext,
  translateWithCoreI18n,
} from '@libs/common';
import { Test } from '@nestjs/testing';

describe('i18n Foundation — Helpers, Core Engine & I18nService (Pure Unit)', () => {
  describe('Locale constants & tag normalization helpers', () => {
    it('khai báo đúng tập hằng số ngôn ngữ, namespace và HTTP headers chuẩn', () => {
      expect(SUPPORTED_LOCALES).toEqual(['vi', 'en']);
      expect(DEFAULT_LOCALE).toBe('vi');
      expect(I18N_NAMESPACES).toEqual({
        COMMON: 'common',
        VALIDATION: 'validation',
      });
      expect(HTTP_HEADERS).toEqual({
        CORRELATION_ID: 'x-correlation-id',
        LOCALE: 'x-locale',
        ACCEPT_LANGUAGE: 'accept-language',
        CONTENT_LANGUAGE: 'content-language',
      });
    });

    it('isSupportedLocale chỉ chấp nhận đúng các mã chuẩn hóa trong SUPPORTED_LOCALES', () => {
      expect(isSupportedLocale('vi')).toBe(true);
      expect(isSupportedLocale('en')).toBe(true);

      expect(isSupportedLocale('EN')).toBe(false);
      expect(isSupportedLocale('en-US')).toBe(false);
      expect(isSupportedLocale('fr')).toBe(false);
      expect(isSupportedLocale('')).toBe(false);
      expect(isSupportedLocale(null)).toBe(false);
      expect(isSupportedLocale(undefined)).toBe(false);
      expect(isSupportedLocale(123)).toBe(false);
    });

    it.each([
      ['vi', 'vi'],
      ['en', 'en'],
      ['  EN  ', 'en'],
      ['en-US', 'en'],
      ['vi-VN', 'vi'],
      ['EN_gb', 'en'],
      ['vi_VN', 'vi'],
      ['en-Latn-US', 'en'],
    ] as const)('normalizeLocaleTag(%p) chuẩn hóa đúng về %p', (input, expected) => {
      expect(normalizeLocaleTag(input)).toBe(expected);
    });

    it.each([undefined, null, '', '   ', 'fr', 'fr-FR', 'ja_JP', '*', '-en', '_vi'])(
      'normalizeLocaleTag(%p) trả về undefined khi thẻ rỗng, sai cấu trúc hoặc không hỗ trợ',
      (input) => {
        expect(normalizeLocaleTag(input)).toBeUndefined();
      },
    );

    it('ensureSupportedLocale chuẩn hóa thẻ hợp lệ và hạ cấp mọi giá trị bẩn về DEFAULT_LOCALE', () => {
      expect(ensureSupportedLocale('EN_gb')).toBe('en');
      expect(ensureSupportedLocale('vi-VN')).toBe('vi');
      expect(ensureSupportedLocale('fr-CA')).toBe('vi');
      expect(ensureSupportedLocale('')).toBe('vi');
      expect(ensureSupportedLocale(null)).toBe('vi');
      expect(ensureSupportedLocale(undefined)).toBe('vi');
      expect(ensureSupportedLocale({ locale: 'en' })).toBe('vi');
    });
  });

  describe('parseAcceptLanguage (RFC 9110 & DoS Guard)', () => {
    it('chọn đúng ngôn ngữ được hỗ trợ có trọng số q cao nhất và giữ thứ tự gốc khi bằng điểm', () => {
      expect(parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5')).toBe('en');
      expect(parseAcceptLanguage('en-US;q=0.7, vi-VN;q=0.9')).toBe('vi');
      expect(parseAcceptLanguage('en;q=0.8, vi;q=0.8')).toBe('en');
      expect(parseAcceptLanguage('vi;q=0.8, en;q=0.8')).toBe('vi');
      expect(parseAcceptLanguage(['fr;q=0.9', 'EN_gb ; q=0.8'])).toBe('en');
    });

    it('tuyệt đối từ chối ngôn ngữ có q=0, tham số ; hỏng/lặp và các trọng số q rác (NaN, âm, > 1)', () => {
      expect(parseAcceptLanguage('en;q=0')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=0.000, fr;q=0.9')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=0, vi;q=0.4')).toBe('vi');

      expect(parseAcceptLanguage('en;q=abc')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=-0.5')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=1.5')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=')).toBeUndefined();
      expect(parseAcceptLanguage('en;q')).toBeUndefined();
      expect(parseAcceptLanguage('en;')).toBeUndefined();
      expect(parseAcceptLanguage('en;foo=bar')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=0.8;q=0.9')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=0;q=1')).toBeUndefined();
      expect(parseAcceptLanguage('en;q=1.5, vi;q=0.2')).toBe('vi');
    });

    it('cắt ngưỡng chống Header DoS ở tối đa 1024 ký tự (không làm cụt đuôi ;q=0) và 32 thẻ ngôn ngữ', () => {
      const oversizedTailHeader = `${'fr-FR;q=0.9, '.repeat(200)}en;q=1.0`;
      expect(oversizedTailHeader.length).toBeGreaterThan(1024);
      expect(parseAcceptLanguage(oversizedTailHeader)).toBeUndefined();

      // Thẻ en;q=0 nằm vắt ngang đúng ranh giới cắt 1024 ký tự (cả khi tổng số thẻ < 32): tuyệt đối không được cắt cụt thành 'en' (q=1)
      const twoTagsStraddlingAtSemicolon = `fr-${'a'.repeat(1018)},en;q=0`;
      expect(twoTagsStraddlingAtSemicolon.length).toBe(1028);
      expect(parseAcceptLanguage(twoTagsStraddlingAtSemicolon)).toBeUndefined();

      const twoTagsStraddlingMidQ = `fr-${'a'.repeat(1016)},en;q=0`;
      expect(twoTagsStraddlingMidQ.length).toBe(1026);
      expect(parseAcceptLanguage(twoTagsStraddlingMidQ)).toBeUndefined();

      const straddlingQZeroMidParam = `${'fr,'.repeat(340)}en;q=0`;
      expect(straddlingQZeroMidParam.length).toBe(1026);
      expect(parseAcceptLanguage(straddlingQZeroMidParam)).toBeUndefined();

      const straddlingQZeroAtSemicolon = `${'fr,'.repeat(340)}  en;q=0`;
      expect(straddlingQZeroAtSemicolon.length).toBe(1028);
      expect(parseAcceptLanguage(straddlingQZeroAtSemicolon)).toBeUndefined();

      const singleOversizedTokenWithQZero = `${' '.repeat(1022)}en;q=0`;
      expect(singleOversizedTokenWithQZero.length).toBe(1028);
      expect(parseAcceptLanguage(singleOversizedTokenWithQZero)).toBeUndefined();

      const oversizedHeadValidHeader = `en;q=0.8, ${'fr-FR;q=0.9, '.repeat(500)}`;
      expect(oversizedHeadValidHeader.length).toBeGreaterThan(5000);
      expect(parseAcceptLanguage(oversizedHeadValidHeader)).toBe('en');

      const thirtyThreeTags = `${Array.from({ length: 32 }, () => 'fr').join(',')},en;q=1.0`;
      expect(thirtyThreeTags.length).toBeLessThan(1024);
      expect(parseAcceptLanguage(thirtyThreeTags)).toBeUndefined();

      const thirtyTwoTagsWithEnLast = `${Array.from({ length: 31 }, () => 'fr').join(',')},en;q=0.5`;
      expect(parseAcceptLanguage(thirtyTwoTagsWithEnLast)).toBe('en');
    });
  });

  describe('resolveLocaleFromHeaders', () => {
    it('ưu tiên x-locale hợp lệ trước Accept-Language và hạ cấp an toàn về vi', () => {
      expect(
        resolveLocaleFromHeaders({
          [HTTP_HEADERS.LOCALE]: 'en-US',
          [HTTP_HEADERS.ACCEPT_LANGUAGE]: 'vi-VN,vi;q=0.9',
        }),
      ).toBe('en');

      expect(
        resolveLocaleFromHeaders({
          [HTTP_HEADERS.LOCALE]: ['EN_gb', 'vi'],
          [HTTP_HEADERS.ACCEPT_LANGUAGE]: 'vi',
        }),
      ).toBe('en');

      expect(
        resolveLocaleFromHeaders({
          [HTTP_HEADERS.LOCALE]: 'fr',
          [HTTP_HEADERS.ACCEPT_LANGUAGE]: 'en-US;q=0.8',
        }),
      ).toBe('en');

      expect(
        resolveLocaleFromHeaders({
          [HTTP_HEADERS.LOCALE]: 'fr',
          [HTTP_HEADERS.ACCEPT_LANGUAGE]: 'en;q=0, de;q=0.9',
        }),
      ).toBe('vi');

      expect(resolveLocaleFromHeaders(undefined)).toBe('vi');
    });
  });

  describe('Core i18next dictionaries, HTML-escape safety & I18nService CLS isolation', () => {
    it('nạp đủ 9 mã COMMON_ERROR_CODES và từ điển validation cho cả vi và en ngay trên RAM', () => {
      for (const code of Object.values(COMMON_ERROR_CODES)) {
        const key = `common:errors.${code}`;
        expect(hasCoreI18nKey(key, 'vi')).toBe(true);
        expect(hasCoreI18nKey(key, 'en')).toBe(true);

        const viText = translateWithCoreI18n(key, { locale: 'vi' });
        const enText = translateWithCoreI18n(key, { locale: 'en' });
        expect(viText).not.toBe(key);
        expect(enText).not.toBe(key);
        expect(viText).not.toBe(enText);
      }

      expect(
        translateWithCoreI18n('validation:too_small.string', {
          locale: 'vi',
          args: { minimum: 8 },
        }),
      ).toBe('Phải có ít nhất 8 ký tự');

      expect(
        translateWithCoreI18n('validation:too_small.string', {
          locale: 'en',
          args: { minimum: 8 },
        }),
      ).toBe('Must contain at least 8 characters');

      expect(
        translateWithCoreI18n('validation:unrecognized_keys', {
          locale: 'en',
          args: { key: 'isAdmin' },
        }),
      ).toBe('Unrecognized field is not allowed: isAdmin');
    });

    it('đảm bảo đối xứng 100% cấu trúc khóa và tập biến nội suy {{...}} giữa từ điển vi và en', () => {
      const collectLeafPlaceholders = (
        obj: Record<string, unknown>,
        prefix = '',
      ): Map<string, string[]> => {
        const result = new Map<string, string[]>();
        for (const [k, v] of Object.entries(obj)) {
          const pathKey = prefix ? `${prefix}.${k}` : k;
          if (typeof v === 'string') {
            const tokens = Array.from(v.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g), (m) => m[1]).sort();
            result.set(pathKey, tokens);
          } else if (v !== null && typeof v === 'object') {
            for (const [childKey, childTokens] of collectLeafPlaceholders(
              v as Record<string, unknown>,
              pathKey,
            )) {
              result.set(childKey, childTokens);
            }
          }
        }
        return result;
      };

      const localesRoot = resolve(__dirname, '../../../libs/common/i18n/locales');

      for (const ns of Object.values(I18N_NAMESPACES)) {
        const viBundle = JSON.parse(
          readFileSync(join(localesRoot, 'vi', `${ns}.json`), 'utf8'),
        ) as Record<string, unknown>;
        const enBundle = JSON.parse(
          readFileSync(join(localesRoot, 'en', `${ns}.json`), 'utf8'),
        ) as Record<string, unknown>;

        const viMap = collectLeafPlaceholders(viBundle);
        const enMap = collectLeafPlaceholders(enBundle);

        expect(Array.from(enMap.keys()).sort()).toEqual(Array.from(viMap.keys()).sort());
        for (const [leafKey, viTokens] of viMap.entries()) {
          expect(enMap.get(leafKey)).toEqual(viTokens);
        }
      }
    });

    it("không tự động HTML-escape các ký tự đặc biệt (' & / < >) khi nội suy chuỗi JSON API", () => {
      registerLocaleNamespace('escape_guard_ns', {
        vi: {
          shopBanner: 'Cửa hàng: {{label}}',
        },
        en: {
          shopBanner: 'Store: {{label}}',
        },
      });

      const rawLabel = "Shop's & Co / <Official>";

      expect(
        translateWithCoreI18n('escape_guard_ns:shopBanner', {
          locale: 'vi',
          args: { label: rawLabel },
        }),
      ).toBe("Cửa hàng: Shop's & Co / <Official>");

      expect(
        translateWithCoreI18n('escape_guard_ns:shopBanner', {
          locale: 'en',
          args: { label: rawLabel },
        }),
      ).toBe("Store: Shop's & Co / <Official>");
    });

    it('cô lập biến nội suy args khỏi cờ điều khiển TOptions của i18next (chống Option Injection / Return-Type Corruption)', () => {
      registerLocaleNamespace('option_guard_ns', {
        vi: {
          auditLog: 'Phạm vi={{ns}}, chi tiết={{returnDetails}}',
        },
        en: {
          auditLog: 'Scope={{ns}}, details={{returnDetails}}',
        },
      });

      const commonTranslated = translateWithCoreI18n('errors.BAD_REQUEST', {
        locale: 'vi',
        args: {
          ns: 'evil_ns',
          returnDetails: true,
          returnObjects: true,
          skipInterpolation: true,
          defaultValue: 'Hijacked fallback',
          lng: 'en',
        },
      });

      expect(typeof commonTranslated).toBe('string');
      expect(commonTranslated).toBe('Yêu cầu không hợp lệ');

      const interpolatedReservedKeys = translateWithCoreI18n('option_guard_ns:auditLog', {
        locale: 'en',
        args: {
          ns: 'catalog',
          returnDetails: true,
          skipInterpolation: true,
        },
      });

      expect(typeof interpolatedReservedKeys).toBe('string');
      expect(interpolatedReservedKeys).toBe('Scope=catalog, details=true');
    });

    it('hỗ trợ AppI18nModule.forFeature nạp động từ thư mục đĩa theo SUPPORTED_LOCALES', async () => {
      const tempDir = mkdtempSync(join(tmpdir(), 'trendify-i18n-ns-'));

      try {
        writeFileSync(
          join(tempDir, 'vi.json'),
          JSON.stringify({ welcome: 'Chào {{user}}' }),
          'utf8',
        );
        writeFileSync(
          join(tempDir, 'en.json'),
          JSON.stringify({ welcome: 'Welcome {{user}}' }),
          'utf8',
        );

        const moduleRef = await Test.createTestingModule({
          imports: [
            AppClsModule.forWorker(),
            AppI18nModule.forRoot(),
            AppI18nModule.forFeature('disk_feature_ns', tempDir),
          ],
        }).compile();

        const i18nService = moduleRef.get(I18nService);
        expect(i18nService.exists('disk_feature_ns:welcome', 'vi')).toBe(true);
        expect(i18nService.exists('disk_feature_ns:welcome', 'en')).toBe(true);
        expect(
          i18nService.t('disk_feature_ns:welcome', {
            locale: 'en',
            args: { user: 'Alice' },
          }),
        ).toBe('Welcome Alice');
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('cô lập tuyệt đối ngôn ngữ CLS giữa các luồng bất đồng bộ chạy song song', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          AppClsModule.forWorker(),
          AppI18nModule.forRoot(),
          AppI18nModule.forFeature('parallel_ns', {
            vi: { status: 'Đơn {{id}} đang xử lý' },
            en: { status: 'Order {{id}} is processing' },
          }),
        ],
      }).compile();

      const cls = moduleRef.get<ClsService<AppClsStore>>(ClsService);
      const i18nService = moduleRef.get(I18nService);

      // Khi đứng ngoài CLS context, mặc định an toàn về 'vi'
      expect(i18nService.getLocale()).toBe('vi');
      expect(i18nService.t('errors.UNAUTHORIZED')).toBe('Vui lòng đăng nhập để tiếp tục');
      expect(
        i18nService.t('missing_ns:unknown_key', {
          defaultValue: 'Fallback mặc định',
        }),
      ).toBe('Fallback mặc định');

      const tasks = Array.from({ length: 24 }, (_, idx) => {
        const targetLocale: SupportedLocale = idx % 2 === 0 ? 'vi' : 'en';
        return runWithAsyncContext(
          cls,
          {
            correlationId: `corr-${idx}`,
            locale: targetLocale,
          },
          async () => {
            await new Promise((resolve) => setTimeout(resolve, (idx % 4) * 5));
            const currentLocale = i18nService.getLocale();
            const translated = i18nService.t('parallel_ns:status', {
              args: { id: idx },
            });
            return { idx, targetLocale, currentLocale, translated };
          },
        );
      });

      const results = await Promise.all(tasks);

      for (const item of results) {
        expect(item.currentLocale).toBe(item.targetLocale);
        expect(item.translated).toBe(
          item.targetLocale === 'vi'
            ? `Đơn ${item.idx} đang xử lý`
            : `Order ${item.idx} is processing`,
        );
      }
    });
  });
});
