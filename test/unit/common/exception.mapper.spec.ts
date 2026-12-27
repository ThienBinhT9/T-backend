import {
  AppClsModule,
  type AppClsStore,
  AppI18nModule,
  COMMON_ERROR_CODES,
  ClsService,
  DomainException,
  ERROR_CATEGORIES,
  HTTP_HEADERS,
  HttpExceptionFilter,
  I18nService,
  ValidationException,
  mapExceptionToHttpError,
  registerLocaleNamespace,
  runWithAsyncContext,
} from '@libs/common';
import { type AppConfig } from '@libs/config';
import {
  type ArgumentsHost,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

describe('mapExceptionToHttpError — Localized Error Mapping & Sanitization (Pure Unit)', () => {
  beforeAll(() => {
    registerLocaleNamespace('order_mapper_test', {
      vi: {
        limitExceeded: 'Đơn hàng của {{shopLabel}} vượt hạn mức {{maxItems}} sản phẩm',
      },
      en: {
        limitExceeded: 'Order for {{shopLabel}} exceeds limit of {{maxItems}} items',
      },
    });
  });

  it.each([
    [ERROR_CATEGORIES.UNAUTHORIZED, HttpStatus.UNAUTHORIZED],
    [ERROR_CATEGORIES.FORBIDDEN, HttpStatus.FORBIDDEN],
    [ERROR_CATEGORIES.NOT_FOUND, HttpStatus.NOT_FOUND],
    [ERROR_CATEGORIES.CONFLICT, HttpStatus.CONFLICT],
    [ERROR_CATEGORIES.BUSINESS_RULE, HttpStatus.UNPROCESSABLE_ENTITY],
  ])(
    'dịch đúng DomainException category %s sang HTTP status %i cho cả vi/en, giữ nguyên ký tự đặc biệt và tuyệt đối không lộ metadata/i18nArgs',
    (category, expectedStatus) => {
      const rootCause = new Error('pg constraint check');
      const exception = new DomainException(
        {
          code: 'ORDER_ITEM_LIMIT_EXCEEDED',
          category,
          i18nKey: 'order_mapper_test:limitExceeded',
          fallbackMessage: 'Order item limit exceeded (internal stack trace)',
        },
        {
          i18nArgs: {
            shopLabel: "Shop's & Co / <Official>",
            maxItems: 50,
          },
          metadata: {
            secretInternalId: 'internal-123',
            sqlState: '23514',
          },
          cause: rootCause,
        },
      );

      expect(exception.message).toBe('Order item limit exceeded (internal stack trace)');
      expect(exception.cause).toBe(rootCause);
      expect(exception.i18nKey).toBe('order_mapper_test:limitExceeded');

      const viResult = mapExceptionToHttpError(exception, {
        isProduction: true,
        locale: 'vi',
      });
      const enResult = mapExceptionToHttpError(exception, {
        isProduction: true,
        locale: 'en',
      });
      const legacyBooleanCallResult = mapExceptionToHttpError(exception, true);

      expect(viResult).toEqual({
        status: expectedStatus,
        body: {
          success: false,
          error: {
            code: 'ORDER_ITEM_LIMIT_EXCEEDED',
            message: "Đơn hàng của Shop's & Co / <Official> vượt hạn mức 50 sản phẩm",
          },
        },
      });
      expect(legacyBooleanCallResult).toEqual(viResult);

      expect(enResult).toEqual({
        status: expectedStatus,
        body: {
          success: false,
          error: {
            code: 'ORDER_ITEM_LIMIT_EXCEEDED',
            message: "Order for Shop's & Co / <Official> exceeds limit of 50 items",
          },
        },
      });

      expect('metadata' in viResult.body.error).toBe(false);
      expect('i18nArgs' in viResult.body.error).toBe(false);
      expect('metadata' in enResult.body.error).toBe(false);
      expect('i18nArgs' in enResult.body.error).toBe(false);
    },
  );

  it('fallback về fallbackMessage hoặc i18nKey khi khóa dịch DomainException chưa đăng ký trong từ điển', () => {
    const withFallback = new DomainException({
      code: 'EXPERIMENTAL_FEATURE_DISABLED',
      category: ERROR_CATEGORIES.BUSINESS_RULE,
      i18nKey: 'unregistered_ns:feature_disabled',
      fallbackMessage: 'Feature is temporarily disabled',
    });

    expect(withFallback.message).toBe('Feature is temporarily disabled');
    expect(mapExceptionToHttpError(withFallback, { isProduction: true, locale: 'en' })).toEqual({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      body: {
        success: false,
        error: {
          code: 'EXPERIMENTAL_FEATURE_DISABLED',
          message: 'Feature is temporarily disabled',
        },
      },
    });

    const withoutFallback = new DomainException({
      code: 'RAW_KEY_ERROR',
      category: ERROR_CATEGORIES.CONFLICT,
      i18nKey: 'unregistered_ns:raw_key',
    });
    expect(withoutFallback.message).toBe('unregistered_ns:raw_key');
  });

  it('ánh xạ ValidationException sang 400 VALIDATION_FAILED theo ngôn ngữ đích hoặc giữ nguyên custom message riêng', () => {
    const defaultValidationEx = new ValidationException([
      {
        field: 'email',
        message: 'Invalid email address',
        code: 'invalid_format',
      },
    ]);

    expect(defaultValidationEx.hasCustomMessage).toBe(false);
    expect(
      mapExceptionToHttpError(defaultValidationEx, { isProduction: false, locale: 'vi' }),
    ).toEqual({
      status: HttpStatus.BAD_REQUEST,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.VALIDATION_FAILED,
          message: 'Dữ liệu đầu vào không hợp lệ',
          errors: [
            {
              field: 'email',
              message: 'Invalid email address',
              code: 'invalid_format',
            },
          ],
        },
      },
    });

    expect(
      mapExceptionToHttpError(defaultValidationEx, { isProduction: false, locale: 'en' }),
    ).toEqual({
      status: HttpStatus.BAD_REQUEST,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.VALIDATION_FAILED,
          message: 'Invalid input data',
          errors: [
            {
              field: 'email',
              message: 'Invalid email address',
              code: 'invalid_format',
            },
          ],
        },
      },
    });

    const customValidationEx = new ValidationException(
      [{ field: 'file', message: 'CSV malformed', code: 'custom' }],
      'Custom CSV import error',
    );
    expect(customValidationEx.hasCustomMessage).toBe(true);
    expect(
      mapExceptionToHttpError(customValidationEx, { isProduction: true, locale: 'vi' }).body.error
        .message,
    ).toBe('Custom CSV import error');
  });

  it('dịch chuẩn các HttpException < 500 (404 ROUTE_NOT_FOUND, 429 RATE_LIMIT_EXCEEDED, 4xx mặc định) sang vi và en', () => {
    const notFoundException = new NotFoundException('Cannot GET /v1/unknown');
    const rateLimitException = new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS);
    const teapotException = new HttpException('Teapot', HttpStatus.I_AM_A_TEAPOT);

    expect(
      mapExceptionToHttpError(notFoundException, { isProduction: false, locale: 'vi' }),
    ).toEqual({
      status: HttpStatus.NOT_FOUND,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
          message: 'Đường dẫn yêu cầu không tồn tại',
        },
      },
    });

    expect(
      mapExceptionToHttpError(notFoundException, { isProduction: true, locale: 'en' }),
    ).toEqual({
      status: HttpStatus.NOT_FOUND,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
          message: 'The requested route was not found',
        },
      },
    });

    expect(
      mapExceptionToHttpError(rateLimitException, { isProduction: true, locale: 'vi' }),
    ).toEqual({
      status: HttpStatus.TOO_MANY_REQUESTS,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.RATE_LIMIT_EXCEEDED,
          message: 'Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau',
        },
      },
    });

    expect(
      mapExceptionToHttpError(rateLimitException, { isProduction: true, locale: 'en' }),
    ).toEqual({
      status: HttpStatus.TOO_MANY_REQUESTS,
      body: {
        success: false,
        error: {
          code: COMMON_ERROR_CODES.RATE_LIMIT_EXCEEDED,
          message: 'Too many requests, please try again later',
        },
      },
    });

    expect(
      mapExceptionToHttpError(teapotException, { isProduction: true, locale: 'en' }).body.error,
    ).toEqual({
      code: COMMON_ERROR_CODES.BAD_REQUEST,
      message: 'Bad request',
    });
  });

  it('giữ thông điệp kỹ thuật >= 500 ở Dev/Test nhưng ẩn tuyệt đối và dịch chuẩn vi/en trên Production', () => {
    const rawDbError = new Error('relation "secret_users_table" does not exist');
    const serviceDownHttpError = new ServiceUnavailableException(
      'Redis cluster 10.0.0.12:6379 ECONNREFUSED',
    );

    const devUnknownResult = mapExceptionToHttpError(rawDbError, {
      isProduction: false,
      locale: 'en',
    });
    const prodViUnknownResult = mapExceptionToHttpError(rawDbError, {
      isProduction: true,
      locale: 'vi',
    });
    const prodEnUnknownResult = mapExceptionToHttpError(rawDbError, {
      isProduction: true,
      locale: 'en',
    });
    const nonErrorThrowResult = mapExceptionToHttpError('string panic', {
      isProduction: false,
      locale: 'en',
    });

    expect(devUnknownResult.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(devUnknownResult.body.error).toEqual({
      code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'relation "secret_users_table" does not exist',
    });

    expect(prodViUnknownResult.body.error).toEqual({
      code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'Đã xảy ra lỗi hệ thống, vui lòng thử lại sau',
    });

    expect(prodEnUnknownResult.body.error).toEqual({
      code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'An internal server error occurred, please try again later',
    });

    expect(nonErrorThrowResult.body.error).toEqual({
      code: COMMON_ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'An internal server error occurred, please try again later',
    });

    expect(
      mapExceptionToHttpError(serviceDownHttpError, { isProduction: false, locale: 'en' }).body
        .error,
    ).toEqual({
      code: COMMON_ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'Redis cluster 10.0.0.12:6379 ECONNREFUSED',
    });

    expect(
      mapExceptionToHttpError(serviceDownHttpError, { isProduction: true, locale: 'en' }).body
        .error,
    ).toEqual({
      code: COMMON_ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'Service is temporarily unavailable, please try again later',
    });
  });

  it('HttpExceptionFilter ưu tiên CLS_KEYS.LOCALE, tự fallback về request.headers khi CLS chưa có locale và luôn đính kèm Content-Language', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppClsModule.forWorker(), AppI18nModule.forRoot()],
    }).compile();

    const cls = moduleRef.get<ClsService<AppClsStore>>(ClsService);
    const i18nService = moduleRef.get(I18nService);
    const prodConfig = { isProduction: true } as AppConfig;

    const filterWithI18n = new HttpExceptionFilter(cls, prodConfig, i18nService);
    const filterWithoutOptionalI18n = new HttpExceptionFilter(cls, prodConfig);

    const invokeFilter = (
      filter: HttpExceptionFilter,
      exception: unknown,
      headers: Record<string, string | string[] | undefined>,
    ) => {
      const responseHeaders: Record<string, string> = {};
      let sentStatus = 0;
      let sentBody: unknown;

      const replyStub = {
        header: (name: string, value: string) => {
          responseHeaders[name] = value;
          return replyStub;
        },
        status: (code: number) => {
          sentStatus = code;
          return replyStub;
        },
        send: (payload: unknown) => {
          sentBody = payload;
          return Promise.resolve(replyStub);
        },
      };

      const hostStub = {
        switchToHttp: () => ({
          getRequest: () => ({ method: 'GET', url: '/v1/orders', headers }),
          getResponse: () => replyStub,
        }),
      } as unknown as ArgumentsHost;

      filter.catch(exception, hostStub);
      return { responseHeaders, sentStatus, sentBody };
    };

    // 1. Ngoài CLS context (CLS chưa nạp locale) + không inject I18nService: tự fallback đọc x-locale từ headers
    const fallbackHeaderCapture = invokeFilter(
      filterWithoutOptionalI18n,
      new NotFoundException('Cannot GET /v1/orders'),
      { [HTTP_HEADERS.LOCALE]: 'en-US' },
    );

    expect(fallbackHeaderCapture.sentStatus).toBe(HttpStatus.NOT_FOUND);
    expect(fallbackHeaderCapture.responseHeaders[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
    expect(fallbackHeaderCapture.responseHeaders[HTTP_HEADERS.CORRELATION_ID]).toBeTruthy();
    expect(fallbackHeaderCapture.sentBody).toEqual({
      success: false,
      error: {
        code: COMMON_ERROR_CODES.ROUTE_NOT_FOUND,
        message: 'The requested route was not found',
      },
    });

    // 2. Bên trong CLS context có sẵn locale='en' và correlationId: ưu tiên CLS và dùng I18nService
    const clsCapture = await runWithAsyncContext(
      cls,
      { correlationId: 'corr-filter-en-01', locale: 'en' },
      () =>
        invokeFilter(
          filterWithI18n,
          new DomainException(
            {
              code: 'ORDER_ITEM_LIMIT_EXCEEDED',
              category: ERROR_CATEGORIES.BUSINESS_RULE,
              i18nKey: 'order_mapper_test:limitExceeded',
            },
            {
              i18nArgs: { shopLabel: 'Trendify Official', maxItems: 10 },
            },
          ),
          { [HTTP_HEADERS.LOCALE]: 'vi' },
        ),
    );

    expect(clsCapture.sentStatus).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(clsCapture.responseHeaders[HTTP_HEADERS.CORRELATION_ID]).toBe('corr-filter-en-01');
    expect(clsCapture.responseHeaders[HTTP_HEADERS.CONTENT_LANGUAGE]).toBe('en');
    expect(clsCapture.sentBody).toEqual({
      success: false,
      error: {
        code: 'ORDER_ITEM_LIMIT_EXCEEDED',
        message: 'Order for Trendify Official exceeds limit of 10 items',
      },
    });
  });
});
