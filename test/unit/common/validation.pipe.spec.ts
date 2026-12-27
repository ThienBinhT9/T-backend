import {
  AppClsModule,
  type AppClsStore,
  AppI18nModule,
  CLS_KEYS,
  COMMON_ERROR_CODES,
  ClsService,
  I18nService,
  ValidationException,
  ZodValidationPipe,
  createZodDto,
  registerLocaleNamespace,
  runWithAsyncContext,
} from '@libs/common';
import { Test } from '@nestjs/testing';
import { ClsServiceManager } from 'nestjs-cls';
import { z } from 'zod';

const CheckoutDtoSchema = z.strictObject({
  email: z.email(),
  quantity: z.number().int().gt(0).max(10).multipleOf(2),
  role: z.enum(['BUYER', 'SELLER']),
  tags: z.array(z.string()).min(1).max(3),
  pinCode: z.string().length(6),
  voucherCode: z
    .string()
    .min(4)
    .refine((val) => val.startsWith('TREND_'), {
      params: {
        i18nKey: 'voucher_pipe_test:invalidPrefix',
        i18nArgs: { prefix: 'TREND_' },
      },
    }),
  profile: z.object({
    displayName: z.string().trim().min(2).max(20),
  }),
});

class CheckoutDto extends createZodDto(CheckoutDtoSchema) {}

describe('ZodValidationPipe & createZodDto — Localized Zod v4 Validation (Pure Unit)', () => {
  let cls: ClsService<AppClsStore>;
  let i18nService: I18nService;
  let diPipe: ZodValidationPipe;

  beforeAll(async () => {
    registerLocaleNamespace('voucher_pipe_test', {
      vi: {
        invalidPrefix: 'Mã voucher phải bắt đầu bằng {{prefix}}',
      },
      en: {
        invalidPrefix: 'Voucher code must start with {{prefix}}',
      },
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AppClsModule.forWorker(), AppI18nModule.forRoot()],
    }).compile();

    cls = moduleRef.get<ClsService<AppClsStore>>(ClsService);
    i18nService = moduleRef.get(I18nService);
    diPipe = new ZodValidationPipe(undefined, i18nService);
  });

  it('parse và chuẩn hóa dữ liệu hợp lệ thông qua DTO tạo bởi createZodDto', () => {
    const output = diPipe.transform(
      {
        email: 'dev@trendify.vn',
        quantity: 4,
        role: 'BUYER',
        tags: ['flash-sale'],
        pinCode: '123456',
        voucherCode: 'TREND_2026',
        profile: { displayName: '  Phong Do  ' },
      },
      {
        type: 'body',
        metatype: CheckoutDto,
      },
    );

    expect(output).toEqual({
      email: 'dev@trendify.vn',
      quantity: 4,
      role: 'BUYER',
      tags: ['flash-sale'],
      pinCode: '123456',
      voucherCode: 'TREND_2026',
      profile: { displayName: 'Phong Do' },
    });
  });

  it('dịch đầy đủ các mã lỗi Zod v4 và custom .refine(params.i18nKey) sang Tiếng Việt và Tiếng Anh mà vẫn giữ bất biến field & code', async () => {
    const invalidPayload = {
      email: 'sai-dinh-dang',
      quantity: -3,
      role: 'SUPER_ADMIN',
      tags: [],
      pinCode: '123',
      voucherCode: 'SALE20',
      profile: {},
      hackedFlag: true,
    };

    const captureValidationError = (locale: 'vi' | 'en'): ValidationException => {
      let caught: unknown;
      try {
        diPipe.transform(invalidPayload, {
          type: 'body',
          metatype: CheckoutDto,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ValidationException);
      const validationErr = caught as ValidationException;
      expect(validationErr.code).toBe(COMMON_ERROR_CODES.VALIDATION_FAILED);
      expect(validationErr.message).toBe(
        locale === 'vi' ? 'Dữ liệu đầu vào không hợp lệ' : 'Invalid input data',
      );
      return validationErr;
    };

    const viErr = await runWithAsyncContext(cls, { locale: 'vi' }, () =>
      captureValidationError('vi'),
    );
    const enErr = await runWithAsyncContext(cls, { locale: 'en' }, () =>
      captureValidationError('en'),
    );

    // Cấu trúc kỹ thuật field + code phải bất biến 100% giữa vi và en (BR-01) và không lộ input thô
    for (const item of [...viErr.errors, ...enErr.errors]) {
      expect(Object.keys(item).sort()).toEqual(['code', 'field', 'message']);
    }
    expect(enErr.errors.map(({ field, code }) => ({ field, code }))).toEqual(
      viErr.errors.map(({ field, code }) => ({ field, code })),
    );

    const findMsg = (err: ValidationException, field: string, code?: string) =>
      err.errors.find((item) => item.field === field && (!code || item.code === code))?.message;

    expect(findMsg(viErr, 'email', 'invalid_format')).toBe('Địa chỉ email không hợp lệ');
    expect(findMsg(enErr, 'email', 'invalid_format')).toBe('Invalid email address');

    expect(findMsg(viErr, 'quantity', 'too_small')).toBe('Giá trị phải lớn hơn 0');
    expect(findMsg(enErr, 'quantity', 'too_small')).toBe('Value must be greater than 0');

    expect(findMsg(viErr, 'quantity', 'not_multiple_of')).toBe('Giá trị phải là bội số của 2');
    expect(findMsg(enErr, 'quantity', 'not_multiple_of')).toBe('Value must be a multiple of 2');

    expect(findMsg(viErr, 'role', 'invalid_value')).toBe(
      'Giá trị không hợp lệ (chỉ chấp nhận: BUYER, SELLER)',
    );
    expect(findMsg(enErr, 'role', 'invalid_value')).toBe(
      'Invalid value (allowed options: BUYER, SELLER)',
    );

    expect(findMsg(viErr, 'tags', 'too_small')).toBe('Danh sách phải có ít nhất 1 phần tử');
    expect(findMsg(enErr, 'tags', 'too_small')).toBe('Array must contain at least 1 items');

    expect(findMsg(viErr, 'pinCode', 'too_small')).toBe('Phải có đúng 6 ký tự');
    expect(findMsg(enErr, 'pinCode', 'too_small')).toBe('Must contain exactly 6 characters');

    expect(findMsg(viErr, 'voucherCode', 'custom')).toBe('Mã voucher phải bắt đầu bằng TREND_');
    expect(findMsg(enErr, 'voucherCode', 'custom')).toBe('Voucher code must start with TREND_');

    expect(findMsg(viErr, 'profile.displayName', 'invalid_type')).toBe('Trường này là bắt buộc');
    expect(findMsg(enErr, 'profile.displayName', 'invalid_type')).toBe('This field is required');

    expect(findMsg(viErr, 'hackedFlag', 'unrecognized_keys')).toBe(
      'Trường dữ liệu không được phép: hackedFlag',
    );
    expect(findMsg(enErr, 'hackedFlag', 'unrecognized_keys')).toBe(
      'Unrecognized field is not allowed: hackedFlag',
    );
  });

  it('không bị mù ngôn ngữ CLS khi khởi tạo trực tiếp new ZodValidationPipe(z.uuid()) bên ngoài NestJS DI', () => {
    const manualUuidPipe = new ZodValidationPipe(z.uuid());
    const validId = '550e8400-e29b-41d4-a716-446655440000';

    expect(manualUuidPipe.transform(validId, { type: 'param', data: 'id' })).toBe(validId);

    const managedCls = ClsServiceManager.getClsService<AppClsStore>();

    managedCls.run(() => {
      managedCls.set(CLS_KEYS.LOCALE, 'en');

      let caughtEn: unknown;
      try {
        manualUuidPipe.transform('not-a-uuid', { type: 'param', data: 'id' });
      } catch (err) {
        caughtEn = err;
      }

      expect(caughtEn).toBeInstanceOf(ValidationException);
      const enValidationErr = caughtEn as ValidationException;
      expect(enValidationErr.message).toBe('Invalid input data');
      expect(enValidationErr.errors).toEqual([
        {
          field: 'id',
          code: 'invalid_format',
          message: 'Invalid UUID format',
        },
      ]);
    });

    // Ngoài CLS context, tự động hạ cấp về DEFAULT_LOCALE ('vi')
    let caughtDefaultVi: unknown;
    try {
      manualUuidPipe.transform('not-a-uuid', { type: 'param', data: 'id' });
    } catch (err) {
      caughtDefaultVi = err;
    }

    expect(caughtDefaultVi).toBeInstanceOf(ValidationException);
    const viValidationErr = caughtDefaultVi as ValidationException;
    expect(viValidationErr.message).toBe('Dữ liệu đầu vào không hợp lệ');
    expect(viValidationErr.errors).toEqual([
      {
        field: 'id',
        code: 'invalid_format',
        message: 'Định dạng UUID không hợp lệ',
      },
    ]);
  });

  it('hạ cấp mượt về lưới dự phòng z.locales[locale]() cho các mã lỗi Zod hiếm như invalid_key của z.map', async () => {
    const mapPipe = new ZodValidationPipe(z.map(z.string(), z.number()));
    const badMap = new Map<unknown, unknown>([[{ invalidObjectKey: true }, 99]]);

    const runMapParse = (): ValidationException => {
      try {
        mapPipe.transform(badMap, { type: 'body', data: 'priceMap' });
        throw new Error('Expected ValidationException');
      } catch (err) {
        expect(err).toBeInstanceOf(ValidationException);
        return err as ValidationException;
      }
    };

    const viMapErr = await runWithAsyncContext(cls, { locale: 'vi' }, runMapParse);
    const enMapErr = await runWithAsyncContext(cls, { locale: 'en' }, runMapParse);

    expect(viMapErr.errors[0]?.code).toBe('invalid_key');
    expect(enMapErr.errors[0]?.code).toBe('invalid_key');
    expect(viMapErr.errors[0]?.message).toBeTruthy();
    expect(enMapErr.errors[0]?.message).toBeTruthy();
    expect(viMapErr.errors[0]?.message).not.toBe(enMapErr.errors[0]?.message);
  });

  it('bao phủ đầy đủ các nhánh biên còn lại của validation.json (too_big, invalid_type.default, invalid_format fallback, invalid_union, custom mặc định)', async () => {
    const EdgeSchema = z.object({
      age: z.number().min(18).max(60),
      discount: z.number().lt(100),
      code: z.string().max(4),
      exactCode: z.string().length(4),
      exactArr: z.array(z.number()).length(2),
      bigArr: z.array(z.number()).max(1),
      website: z.url(),
      token: z.jwt(),
      unionField: z.union([z.number(), z.boolean()]),
      plainCustom: z.string().refine(() => false),
      setMin: z.set(z.string()).min(2),
      setMax: z.set(z.string()).max(1),
    });

    class EdgeDto extends createZodDto(EdgeSchema) {}

    const dirtyInput = {
      age: 'not-a-number',
      discount: 100,
      code: 'TOO_LONG',
      exactCode: 'LONG_CODE',
      exactArr: [1, 2, 3],
      bigArr: [1, 2],
      website: 'bad-url',
      token: 'not-a-jwt',
      unionField: 'neither-num-nor-bool',
      plainCustom: 'fail',
      setMin: new Set(['only-one']),
      setMax: new Set(['a', 'b']),
    };

    const enErr = await runWithAsyncContext(cls, { locale: 'en' }, () => {
      try {
        diPipe.transform(dirtyInput, { type: 'body', metatype: EdgeDto });
        throw new Error('Expected ValidationException');
      } catch (err) {
        return err as ValidationException;
      }
    });

    const msgByField = new Map(enErr.errors.map((e) => [`${e.field}:${e.code}`, e.message]));

    expect(msgByField.get('age:invalid_type')).toBe('Invalid data type (expected number)');
    expect(msgByField.get('discount:too_big')).toBe('Value must be less than 100');
    expect(msgByField.get('code:too_big')).toBe('Must contain at most 4 characters');
    expect(msgByField.get('exactCode:too_big')).toBe('Must contain exactly 4 characters');
    expect(msgByField.get('exactArr:too_big')).toBe('Array must contain exactly 2 items');
    expect(msgByField.get('bigArr:too_big')).toBe('Array must contain at most 1 items');
    expect(msgByField.get('website:invalid_format')).toBe('Invalid URL format');
    expect(msgByField.get('token:invalid_format')).toBe('Invalid data format');
    expect(msgByField.get('unionField:invalid_union')).toBe(
      'Input does not match any allowed union schema',
    );
    expect(msgByField.get('plainCustom:custom')).toBe('Value failed custom validation check');
    expect(msgByField.get('setMin:too_small')).toBe('Minimum allowed value is 2');
    expect(msgByField.get('setMax:too_big')).toBe('Maximum allowed value is 1');
  });
});
