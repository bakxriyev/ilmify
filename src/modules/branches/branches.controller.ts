import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchesService, BranchInput } from './branches.service';

/** Branches (filiallar) of the caller's center. Writes: director only. */
@ApiTags('Branches')
@Controller('branches')
export class BranchesController {
  constructor(private readonly service: BranchesService) {}

  @Get()
  @ApiOperation({ summary: 'Filiallar roʻyxati (soni bilan)' })
  list(@Req() req: any) {
    return this.service.list(req);
  }

  @Get('context')
  @ApiOperation({ summary: 'Admin panel filial tanlagichi uchun' })
  context(@Req() req: any) {
    return this.service.context(req);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Filiallar kesimida koʻrsatkichlar (Barchasi)' })
  summary(@Req() req: any, @Query('month') month?: string, @Query('year') year?: string) {
    return this.service.summary(req, month, year);
  }

  @Get(':id')
  get(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.get(req, id);
  }

  @Post()
  @ApiOperation({ summary: 'Filial qoʻshish' })
  create(@Req() req: any, @Body() dto: BranchInput) {
    return this.service.create(req, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Filialni tahrirlash' })
  update(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Body() dto: BranchInput) {
    return this.service.update(req, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Filialni oʻchirish (kerak boʻlsa maʼlumotlarni boshqa filialga koʻchirib)' })
  remove(@Req() req: any, @Param('id', ParseIntPipe) id: number, @Query('move_to') moveTo?: string) {
    return this.service.remove(req, id, moveTo);
  }
}
