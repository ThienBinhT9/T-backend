import { configureHttpApp } from '@libs/common';
import { AppConfig, appConfig } from '@libs/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ClientApiModule } from './client-api.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    ClientApiModule,
    new FastifyAdapter({ trustProxy: true }),
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  await configureHttpApp(app, {
    isProduction: config.isProduction,
    corsOrigins: config.clientCorsOrigins,
  });

  // Chỉ bật trang tài liệu Swagger ở môi trường phát triển, tự động tắt ở Production
  if (!config.isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Trendify Client API')
      .setDescription('Tài liệu API dành cho Mobile App & Web người dùng')
      .setVersion(config.appVersion)
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  await app.listen(config.clientApiPort, '0.0.0.0');

  Logger.log(
    `Client API is running on http://localhost:${config.clientApiPort} (${config.nodeEnv})`,
    'Bootstrap',
  );
}

void bootstrap();
