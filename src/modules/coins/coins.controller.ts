import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'crypto';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { SuperAdminOnly } from '../../common/public.decorator';
import { CoinsService } from './coins.service';

const productImage = FileInterceptor('image', {
  storage: diskStorage({
    destination: './uploads/market',
    filename: (_req, file, cb) => cb(null, `p-${randomBytes(10).toString('hex')}${extname(file.originalname || '').toLowerCase().slice(0, 6) || '.jpg'}`),
  }),
  fileFilter: (_req, file, cb) => {
    if (!/^image\/(jpe?g|png|webp|gif)$/.test(file.mimetype)) cb(new BadRequestException('Faqat rasm yuklang (jpg, png, webp)'), false);
    else cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});

/** Coins students earn for homework, and the center's coin market. */
@ApiTags('Coins and market')
@Controller('coins')
export class CoinsController {
  constructor(private readonly svc: CoinsService) {}

  @Get('me')
  me(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.me(req, studentId);
  }

  @Get('leaderboard')
  leaderboard(@Query('scope') scope: string, @Query('group_id') groupId: string, @Req() req: any) {
    return this.svc.leaderboard(req, scope, groupId);
  }

  /** scope=all | branch (branch_id) | group (group_id); student_id for a parent's child. */
  @Get('ranking')
  ranking(@Query() query: any, @Req() req: any) {
    return this.svc.ranking(req, query);
  }

  @Get('market')
  market(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.market(req, studentId);
  }

  @Post('market/buy')
  buy(@Body() body: any, @Req() req: any) {
    return this.svc.buy(req, body);
  }

  @Get('orders')
  orders(@Query('student_id') studentId: string, @Req() req: any) {
    return this.svc.myOrders(req, studentId);
  }

  /** Teacher or admin: give or take coins by hand. */
  @Post('grant')
  grant(@Body() body: any, @Req() req: any) {
    return this.svc.grant(req, body);
  }

  /* --------------------------------------------------------------- admin */
  @Get('admin/orders')
  adminOrders(@Query('status') status: string, @Req() req: any) {
    return this.svc.adminOrders(req, status);
  }

  @Post('admin/orders/:id/deliver')
  deliver(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.svc.deliver(req, id);
  }

  @Post('admin/orders/:id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() body: any, @Req() req: any) {
    return this.svc.cancelOrder(req, id, body);
  }

  @Get('admin/products')
  adminProducts(@Req() req: any) {
    return this.svc.adminProducts(req);
  }

  /* The center's own admin runs its market too: same product rules as the super admin, own center only. */
  @Post('admin/products')
  @UseInterceptors(productImage)
  adminCreate(@Req() req: any, @Body() body: any, @UploadedFile() file?: Express.Multer.File) {
    return this.svc.createProduct(this.svc.adminCenter(req), body, file);
  }

  @Patch('admin/products/:id')
  @UseInterceptors(productImage)
  adminUpdate(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any, @UploadedFile() file?: Express.Multer.File) {
    return this.svc.updateProduct(this.svc.adminCenter(req), id, body, file);
  }

  @Delete('admin/products/:id')
  adminRemove(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteProduct(this.svc.adminCenter(req), id);
  }

  /* --------------------------------------------- super admin: the market */
  @SuperAdminOnly()
  @Get('super/centers/:cid/products')
  superProducts(@Param('cid', ParseIntPipe) cid: number) {
    return this.svc.superProducts(cid);
  }

  @SuperAdminOnly()
  @Post('super/centers/:cid/products')
  @UseInterceptors(productImage)
  create(@Param('cid', ParseIntPipe) cid: number, @Body() body: any, @UploadedFile() file?: Express.Multer.File) {
    return this.svc.createProduct(cid, body, file);
  }

  @SuperAdminOnly()
  @Patch('super/centers/:cid/products/:id')
  @UseInterceptors(productImage)
  update(@Param('cid', ParseIntPipe) cid: number, @Param('id', ParseIntPipe) id: number, @Body() body: any, @UploadedFile() file?: Express.Multer.File) {
    return this.svc.updateProduct(cid, id, body, file);
  }

  @SuperAdminOnly()
  @Delete('super/centers/:cid/products/:id')
  remove(@Param('cid', ParseIntPipe) cid: number, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteProduct(cid, id);
  }
}
