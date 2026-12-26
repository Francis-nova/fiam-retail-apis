import '@app/common/observability/telemetry'; // must stay first
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  HttpExceptionFilter,
  LogFieldsInterceptor,
  PAYMENT_ACCOUNT_PROVISIONING_QUEUE,
  initErrorTracking,
  requestContextMiddleware,
} from '@app/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { hardenHttp, swaggerEnabled } from '@app/common';
import { AppModule } from './app.module';
import { PaymentConfig } from './config/configuration';

async function bootstrap() {
  initErrorTracking('payment');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // Keeps req.rawBody so a rejected webhook can be logged exactly as sent.
    rawBody: true,
  });
  app.useLogger(app.get(PinoLogger));
  app.use(requestContextMiddleware);
  hardenHttp(app);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LogFieldsInterceptor());

  const configService =
    app.get<ConfigService<PaymentConfig, true>>(ConfigService);
  if (configService.get('env', { infer: true }) !== 'production') {
    app.enableCors({
      origin: configService.get('corsOrigin', { infer: true }),
      methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
      credentials: true,
    });
  }

  if (swaggerEnabled(configService.get('env', { infer: true }))) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Fiam Payment API')
      .setDescription(
        'Wallet/address provisioning, provider webhook, and wallet-read endpoints.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  const rabbitmqUrl = configService.get<string>('rabbitmq.url', {
    infer: true,
  });
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.RMQ,
    options: {
      urls: [rabbitmqUrl],
      queue: PAYMENT_ACCOUNT_PROVISIONING_QUEUE,
      queueOptions: {
        durable: true,
        deadLetterExchange: `${PAYMENT_ACCOUNT_PROVISIONING_QUEUE}.dlx`,
      },
      // Manual ack — required. Auto-ack risks losing a message if the
      // process crashes mid-VFD-call, since RabbitMQ would already have
      // considered it delivered.
      noAck: false,
    },
  });

  await app.startAllMicroservices();
  const port = configService.get('port', { infer: true });
  await app.listen(port, '0.0.0.0');

  const logger = new Logger('Bootstrap');
  logger.log(`Payment API running on port ${port}`);
}
void bootstrap();
