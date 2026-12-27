import { configureHttpApp } from '@libs/common';
import { AppConfig, appConfig } from '@libs/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { SellerApiModule } from './seller-api.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    SellerApiModule,
    new FastifyAdapter({
      trustProxy: true,
    }),
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  await configureHttpApp(app, {
    isProduction: config.isProduction,
    corsOrigins: config.sellerCorsOrigins,
  });

  // Chỉ bật trang tài liệu Swagger ở môi trường phát triển, tự động tắt ở Production
  if (!config.isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Trendify Seller API')
      .setDescription('Tài liệu API dành cho Kênh Người Bán (Seller Center)')
      .setVersion(config.appVersion)
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  await app.listen(config.sellerApiPort, '0.0.0.0');

  Logger.log(
    `Seller API is running on http://localhost:${config.sellerApiPort} (${config.nodeEnv})`,
    'Bootstrap',
  );
  if (!config.isProduction) {
    Logger.log(`Seller Swagger UI: http://localhost:${config.sellerApiPort}/docs`, 'Bootstrap');
  }
}

void bootstrap();
