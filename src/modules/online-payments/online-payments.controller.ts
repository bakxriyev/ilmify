import { BadRequestException, Body, Controller, Delete, Get, Logger, Param, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { Response } from 'express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { Public } from '../../common/public.decorator';
import { OnlinePaymentsService } from './online-payments.service';
import { ProvidersService } from './providers.service';

const proofUpload = FileInterceptor('file', {
  storage: diskStorage({
    destination: './uploads/payment-proofs',
    // Unguessable names: these pictures show the family's bank transfer.
    filename: (_req, file, cb) => cb(null, `proof-${randomBytes(16).toString('hex')}${extname(file.originalname || '').toLowerCase().slice(0, 6) || '.jpg'}`),
  }),
  fileFilter: (_req, file, cb) => {
    if (!/^image\/(jpe?g|png|webp|heic|heif)$/.test(file.mimetype)) cb(new BadRequestException('Faqat rasm (skrinshot) yuklang'), false);
    else cb(null, true);
  },
  limits: { fileSize: 10 * 1024 * 1024 },
});

/** Students, parents (paying) and the center's admins (settings, screenshots, transactions). */
@ApiTags('Online payments')
@Controller('online-payments')
export class OnlinePaymentsController {
  constructor(private readonly svc: OnlinePaymentsService) {}

  @Get('methods')
  methods(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.publicMethods(req, Number(studentId));
  }

  @Post('checkout')
  checkout(@Body() body: any, @Req() req: any) {
    return this.svc.checkout(req, body);
  }

  @Get('orders/:id')
  order(@Param('id') id: string, @Req() req: any) {
    return this.svc.orderStatus(req, Number(id));
  }

  @Get('proofs')
  proofs(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.myProofs(req, Number(studentId));
  }

  @Post('proofs')
  @UseInterceptors(proofUpload)
  createProof(@Body() body: any, @UploadedFile() file: Express.Multer.File, @Req() req: any) {
    return this.svc.createProof(req, body, file);
  }

  /* ---------------------------------------------------------------- admin */
  @Get('admin/methods')
  adminMethods(@Req() req: any) {
    return this.svc.adminList(req);
  }

  @Post('admin/methods')
  adminCreate(@Body() body: any, @Req() req: any) {
    return this.svc.adminCreate(req, body);
  }

  @Patch('admin/methods/:id')
  adminUpdate(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.adminUpdate(req, Number(id), body);
  }

  @Delete('admin/methods/:id')
  adminDelete(@Param('id') id: string, @Req() req: any) {
    return this.svc.adminDelete(req, Number(id));
  }

  @Get('admin/proofs')
  adminProofs(@Query('status') status: string, @Req() req: any) {
    return this.svc.adminProofs(req, status);
  }

  @Post('admin/proofs/:id/approve')
  approve(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.approveProof(req, Number(id), body);
  }

  @Post('admin/proofs/:id/reject')
  reject(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.rejectProof(req, Number(id), body);
  }

  @Get('admin/transactions')
  transactions(@Query('provider') provider: string, @Req() req: any) {
    return this.svc.adminTransactions(req, provider);
  }
}

/**
 * Called by Payme, Click, Uzum Bank and Paynet themselves: no user token, each request
 * proves itself with the center's own merchant credentials or signature.
 */
@ApiExcludeController()
@Public()
@Controller('pay')
export class PaymentHooksController {
  private readonly log = new Logger('PaymentHooks');

  constructor(private readonly providers: ProvidersService) {}

  @Post('payme/:hook')
  async payme(@Param('hook') hook: string, @Req() req: any, @Res() res: Response) {
    try {
      // Payme: always HTTP 200, errors inside the JSON-RPC body.
      res.status(200).json(await this.providers.payme(hook, req.headers.authorization, req.body));
    } catch (e: any) {
      this.log.error(`payme: ${e.message}`);
      res.status(200).json({ error: { code: -32400, message: { uz: 'Tizim xatosi', ru: 'Системная ошибка', en: 'System error' } }, id: req.body?.id ?? null });
    }
  }

  @Post('click/:hook/:stage')
  async click(@Param('hook') hook: string, @Param('stage') stage: string, @Req() req: any, @Res() res: Response) {
    try {
      res.status(200).json(await this.providers.click(hook, stage, req.body || {}));
    } catch (e: any) {
      this.log.error(`click: ${e.message}`);
      res.status(200).json({ click_trans_id: req.body?.click_trans_id ?? null, merchant_trans_id: req.body?.merchant_trans_id ?? null, error: -7, error_note: 'Failed to update user' });
    }
  }

  @Post('uzum/:hook/:op')
  async uzum(@Param('hook') hook: string, @Param('op') op: string, @Req() req: any, @Res() res: Response) {
    try {
      const r = await this.providers.uzum(hook, op, req.headers.authorization, req.body);
      res.status(r.status).json(r.body);
    } catch (e: any) {
      this.log.error(`uzum: ${e.message}`);
      res.status(400).json({ serviceId: req.body?.serviceId ?? null, timestamp: Date.now(), status: 'FAILED', errorCode: '99999' });
    }
  }

  @Post('paynet/:hook')
  async paynet(@Param('hook') hook: string, @Req() req: any, @Res() res: Response) {
    try {
      const r = await this.providers.paynet(hook, req.headers.authorization, req.body);
      if (r.status === 401) res.status(401).end();
      else res.status(r.status).json(r.body);
    } catch (e: any) {
      this.log.error(`paynet: ${e.message}`);
      res.status(200).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: 102, message: 'System error' } });
    }
  }
}
