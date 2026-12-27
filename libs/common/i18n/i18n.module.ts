import { DynamicModule, Global, Module } from '@nestjs/common';
import { I18nService, registerLocaleNamespace } from './i18n.service';
import type { LocaleResourceMap } from './i18n.type';

@Global()
@Module({})
export class AppI18nModule {
  static forRoot(): DynamicModule {
    return {
      module: AppI18nModule,
      providers: [I18nService],
      exports: [I18nService],
    };
  }

  static forFeature(
    namespace: string,
    localesDirOrResources: string | LocaleResourceMap,
  ): DynamicModule {
    registerLocaleNamespace(namespace, localesDirOrResources);

    return {
      module: AppI18nModule,
    };
  }
}
