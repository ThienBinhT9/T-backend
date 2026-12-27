import { AppConfig, appConfig } from '@libs/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  // Dùng createApplicationContext thay vì create: KHÔNG mở cổng HTTP, KHÔNG khởi tạo Fastify
  const app = await NestFactory.createApplicationContext(WorkerModule);

  // Khi tắt worker, chờ xử lý nốt các job đang chạy dở trong hàng đợi rồi mới đóng kết nối
  app.enableShutdownHooks();

  const config = app.get<AppConfig>(appConfig.KEY);
  Logger.log(`Worker process is running (${config.nodeEnv}, no HTTP port exposed)`, 'Bootstrap');
}

void bootstrap();
