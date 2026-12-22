import { Controller, Get, Post, Body, Patch, Param, Delete, Query, Req, Res, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { ReceiptService } from './receipt.service';
import { PrintReceiptDto, ReprintReceiptDto } from './dto/create-receipt.dto';
import { CreateTemplateDto, UpdateTemplateDto } from './dto/receipt-template.dto';

@ApiTags('Receipt')
@Controller('receipt')
export class ReceiptController {
  constructor(private readonly receiptService: ReceiptService) {}

  @Post('print')
  @ApiOperation({ summary: 'Chek chop etish' })
  print(@Body() dto: PrintReceiptDto, @Req() req?: any) {
    return this.receiptService.print(dto, req?.center_id, req?.user?.id || req?.user?.sub, req?.ip);
  }

  /* The receipts below carry the student's sign-in, so only the center's staff may open them. */
  private staff(req: any) {
    if (req?.user?.principal !== 'admin' && req?.user?.principal !== 'super_admin') throw new ForbiddenException('Ruxsat yoʻq');
  }

  @Get('view')
  @ApiOperation({ summary: 'Chek (bitta yoki bir nechta toʻlov uchun)' })
  view(@Query('payments') payments: string, @Req() req?: any) {
    this.staff(req);
    return this.receiptService.view(String(payments || '').split(',').map(Number), req?.center_id);
  }

  @Get('view.pdf')
  @ApiOperation({ summary: 'Chek PDF (bot yuboradigan fayl)' })
  async pdf(@Query('payments') payments: string, @Req() req: any, @Res() res: any) {
    this.staff(req);
    const file = await this.receiptService.pdf(String(payments || '').split(',').map(Number), req?.center_id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="chek.pdf"' });
    res.end(file);
  }

  @Post('preview')
  @ApiOperation({ summary: 'Sozlamalar uchun namuna chek' })
  preview(@Body() settings: any, @Req() req?: any) {
    this.staff(req);
    return this.receiptService.preview(settings, req?.center_id);
  }

  @Get('history')
  @ApiOperation({ summary: 'Barcha toʻlovlar cheklari' })
  history(@Query('page') page?: string, @Query('limit') limit?: string, @Query('q') search?: string, @Query('state') state?: string, @Req() req?: any) {
    this.staff(req);
    return this.receiptService.history(req?.center_id, Number(page) || 1, Number(limit) || 20, search, state);
  }

  @Post('reprint')
  @ApiOperation({ summary: 'Qayta chop etish' })
  reprint(@Body() dto: ReprintReceiptDto, @Req() req?: any) {
    return this.receiptService.reprint(dto, req?.center_id, req?.user?.id || req?.user?.sub, req?.ip);
  }

  @Get()
  @ApiOperation({ summary: 'Cheklar tarixi' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  findAll(@Query('page') page?: string, @Query('limit') limit?: string, @Req() req?: any) {
    return this.receiptService.findAll(req?.center_id, page ? +page : 1, limit ? +limit : 20);
  }

  // ---- Templates (declared before ':id' so "templates" is not read as an id) ----
  @Get('templates')
  @ApiOperation({ summary: 'Chek shablonlari' })
  findAllTemplates(@Req() req?: any) {
    return this.receiptService.findAllTemplates(req?.center_id);
  }

  @Post('templates')
  @ApiOperation({ summary: 'Shablon yaratish' })
  createTemplate(@Body() dto: CreateTemplateDto, @Req() req?: any) {
    return this.receiptService.createTemplate(dto, req?.center_id);
  }

  @Patch('templates/:id')
  @ApiOperation({ summary: 'Shablonni tahrirlash' })
  updateTemplate(@Param('id') id: string, @Body() dto: UpdateTemplateDto, @Req() req?: any) {
    return this.receiptService.updateTemplate(+id, dto, req?.center_id);
  }

  @Delete('templates/:id')
  @ApiOperation({ summary: 'Shablonni o\'chirish' })
  deleteTemplate(@Param('id') id: string, @Req() req?: any) {
    return this.receiptService.deleteTemplate(+id, req?.center_id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Bitta chek' })
  findOne(@Param('id') id: string, @Req() req?: any) {
    return this.receiptService.findOne(+id, req?.center_id);
  }
}
