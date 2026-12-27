import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config.schema';
import { appConfig } from './namespaces/app.config';
import { databaseConfig } from './namespaces/database.config';
import { rabbitmqConfig } from './namespaces/rabbitmq.config';
import { redisConfig } from './namespaces/redis.config';

const nodeEnv = process.env.NODE_ENV ?? 'development';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: [`.env.${nodeEnv}`, '.env'],
      load: [appConfig, databaseConfig, redisConfig, rabbitmqConfig],
      validate: validateEnv,
    }),
  ],
})
export class AppConfigModule {}
