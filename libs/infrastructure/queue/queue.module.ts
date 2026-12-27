import { Global, Logger, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { QueueService } from './queue.service';

@Global()
@Module({
  providers: [QueueService],
  exports: [QueueService],
})
export class QueueModule implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(QueueModule.name);

  constructor(private readonly queueService: QueueService) {}

  async onModuleInit(): Promise<void> {
    await this.queueService.connect();
    this.logger.log('RabbitMQ connected successfully');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queueService.shutdown();
    this.logger.log('RabbitMQ connection closed gracefully');
  }
}
