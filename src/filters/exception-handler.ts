import {
    ArgumentsHost,
    Catch,
    ExceptionFilter,
    HttpException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import sequelize from 'sequelize';

@Catch()
export class ExceptionHandlerFilter implements ExceptionFilter {
    catch(exception: any, host: ArgumentsHost) {
        const ctx = host.switchToHttp();
        const request = ctx.getRequest<Request>();
        const response = ctx.getResponse<Response>();
        const requestTime = new Date().toISOString();
        const method = request.method;
        const url = request.url;
        const body = request.body || {};

        console.error(`[${requestTime}] ${method} ${url} - XATOLIK:`);
        console.error('  Message:', exception?.message || exception?.toString() || 'Unknown error');

        if (exception instanceof HttpException) {
            const status = exception.getStatus();
            if (status >= 500) {
                console.error('  Stack:', exception.stack);
                if (body && Object.keys(body).length > 0) {
                    console.error('  Body:', JSON.stringify(body).slice(0, 500));
                }
            }
            // What a screen needs to help with the error (e.g. whose phone it is), next to the words.
            const extra = (exception.getResponse() as any)?.extra;
            return response.status(status).json({
                ...(extra && typeof extra === 'object' ? { extra } : {}),
                message: exception.message,
                requestTime,
                url: request.url,
                errorName: exception.name,
                statusCode: status,
            });
        }

        if (exception instanceof sequelize.UniqueConstraintError) {
            console.error('  Sequelize unique error');
            return response.status(400).json({
                message: exception.message,
                requestTime,
                url: request.url,
                error: 'Duplicate value',
                errorName: exception.name,
            });
        }

        // RAISE EXCEPTION from our own database checks: the message is meant for the admin.
        if (exception?.original?.code === 'P0001') {
            return response.status(400).json({
                message: exception.original.message,
                requestTime,
                url: request.url,
                errorName: 'BadRequestException',
                statusCode: 400,
            });
        }

        console.error('  Unhandled error stack:', exception?.stack || 'No stack trace');

        return response.status(500).json({
            message: exception?.message || 'Internal server error',
            requestTime,
            url: request.url,
            errorName: exception?.name,
            statusCode: 500,
        });
    }
}
