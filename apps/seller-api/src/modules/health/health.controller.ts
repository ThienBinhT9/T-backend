import { type HealthCheckResult, HealthService } from '@libs/modules';
import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  @ApiOperation({
    summary: 'Kiểm tra trạng thái sẵn sàng của Seller API (PostgreSQL, Redis & RabbitMQ)',
  })
  async check(@Res({ passthrough: true }) reply: FastifyReply): Promise<HealthCheckResult> {
    const result = await this.healthService.check('seller-api');

    if (result.status === 'degraded') {
      reply.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    return result;
  }
}
