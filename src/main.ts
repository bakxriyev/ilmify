import 'dotenv/config'; // load .env before any module reads process.env
// Business days, months and "today" are Tashkent days, whatever the server's own clock zone.
process.env.TZ = process.env.APP_TZ || 'Asia/Tashkent';
import { NestFactory } from '@nestjs/core';
import { allowedOrigins, jwtSecret } from './config/secrets';
import { AppModule } from './app.module';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { BadRequestException, ValidationPipe, ForbiddenException } from '@nestjs/common';
import { ExceptionHandlerFilter } from './filters/exception-handler';
import compression from 'compression';
import * as express from 'express';
import * as jwt from 'jsonwebtoken';
import { join } from 'path';
import { Request, Response, NextFunction } from 'express';

async function bootstrap() {
  jwtSecret(); // fail fast in production when the signing secret is missing or weak
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      exceptionFactory(errors) {
        const messages: string[] = [];
        function extract(errs: any[]) {
          for (const e of errs) {
            if (e.constraints) messages.push(...Object.values(e.constraints) as string[]);
            if (e.children?.length) extract(e.children);
          }
        }
        extract(errors);
        throw new BadRequestException(messages.join(' && '));
      },
    }),
  );

  app.useGlobalFilters(new ExceptionHandlerFilter());

  // Request logging middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    const { method, url } = req;
    res.on('finish', () => {
      const duration = Date.now() - start;
      if (res.statusCode >= 400) {
        console.log(`[${new Date().toISOString()}] ${method} ${url} ${res.statusCode} ${duration}ms`);
      }
    });
    next();
  });

  app.enableCors({
    origin: allowedOrigins(),
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept', 'Authorization', 'x-center-id', 'x-branch-id', 'x-service-key', 'x-kiosk-token', 'X-Requested-With'],
    credentials: true,
    maxAge: 86400,
  });

  // Katta fayllar yuklash uchun body parser limitini oshirish
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use(express.raw({ limit: '50mb' }));

  // uploads papkasini public qilish
  app.use('/uploads', express.static(join(process.cwd(), 'uploads')));

  // Pages opened inside the student site and the phone app: the live map (built from ./live-map) and
  // the speaking rooms (./speaking-room). They hold no data themselves: the app around them signs
  // the requests. File names change with content.
  for (const [url, dir] of [['/live-map/view', 'live-map'], ['/speaking/view', 'speaking-room']]) {
    app.use(
      url,
      compression(),
      express.static(join(process.cwd(), 'public', dir), {
        setHeaders: (res, path) => res.setHeader('Cache-Control', /-[A-Z0-9]{8}\./.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'),
      }),
    );
  }

  // API docs expose every route; keep them off in production unless asked for.
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true') {
    const config = new DocumentBuilder()
      .setTitle('BAKHRIYEV LC STUDENTS APP api')
      .setDescription('BAKHRIYEV LC STUDENTS APP API description')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api', app, document);
  }

  app.enableShutdownHooks();

  await app.listen(configService.get<number>('appConfig.port'), () => {
    console.log(
      `Server ${configService.get<number>('appConfig.port')} portda ishlamoqda...`,
    );
  });
}
bootstrap();
