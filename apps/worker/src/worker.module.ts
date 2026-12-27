import { AppClsModule, AppI18nModule } from '@libs/common';
import { AppConfigModule } from '@libs/config';
import { CacheModule, DatabaseModule, QueueModule } from '@libs/infrastructure';
import { Module } from '@nestjs/common';

@Module({
  imports: [
    AppConfigModule,
    AppClsModule.forWorker(),
    AppI18nModule.forRoot(),
    DatabaseModule,
    CacheModule,
    QueueModule,
  ],
  providers: [],
})
export class WorkerModule {}
