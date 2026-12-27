// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs', 'dist/**', 'coverage/**', 'node_modules/**', 'scripts/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
  {
    files: ['libs/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/apps/**', 'apps/**'],
              message: 'Tầng libs/ dùng chung tuyệt đối không được import ngược ra apps/!',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['libs/modules/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@nestjs/common',
              importNames: [
                'HttpException',
                'BadRequestException',
                'UnauthorizedException',
                'NotFoundException',
                'ForbiddenException',
                'ConflictException',
                'UnprocessableEntityException',
                'InternalServerErrorException',
                'ServiceUnavailableException',
                'PayloadTooLargeException',
              ],
              message:
                'Tầng libs/modules/ không được phụ thuộc HTTPException! Hãy dùng DomainException từ @libs/common.',
            },
          ],
          patterns: [
            {
              group: ['**/apps/**', 'apps/**'],
              message: 'Tầng libs/ dùng chung tuyệt đối không được import ngược ra apps/!',
            },
          ],
        },
      ],
    },
  },
);
