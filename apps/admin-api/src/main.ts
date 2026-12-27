import { configureHttpApp } from '@libs/common';
import { AppConfig, appConfig } from '@libs/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AdminApiModule } from './admin-api.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AdminApiModule,
    new FastifyAdapter({
      trustProxy: true,
    }),
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  await configureHttpApp(app, {
    isProduction: config.isProduction,
    corsOrigins: config.adminCorsOrigins,
  });

  // Chỉ bật trang tài liệu Swagger nội bộ ở môi trường phát triển
  if (!config.isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Trendify Admin API')
      .setDescription('Tài liệu API nội bộ dành cho hệ thống Quản trị')
      .setVersion(config.appVersion)
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  await app.listen(config.adminApiPort, '0.0.0.0');

  Logger.log(
    `Admin API is running on http://localhost:${config.adminApiPort} (${config.nodeEnv})`,
    'Bootstrap',
  );
  if (!config.isProduction) {
    Logger.log(`Admin Swagger UI: http://localhost:${config.adminApiPort}/docs`, 'Bootstrap');
  }
}

void bootstrap();
