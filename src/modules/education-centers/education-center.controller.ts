import { Public, SuperAdminOnly } from '../../common/public.decorator';
import { Controller, Get, Post, Put, Body, Patch, Param, Delete, UseInterceptors, UploadedFile, Req, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { ApiTags, ApiOperation, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { EducationCenterService } from './education-center.service';
import { CreateEducationCenterDto } from './dto/create-education-center.dto';
import { UpdateEducationCenterDto } from './dto/update-education-center.dto';
import { multerOptions } from '../../config/multer.config';

@ApiTags('Education Centers')
@Controller('education-centers')
export class EducationCenterController {
  constructor(private readonly service: EducationCenterService) {}

  @Get('verify')
  @ApiOperation({ summary: 'Markaz faolligini tekshirish' })
  async verify(@Req() req?: any) {
    const centerId = req?.center_id || req?.headers?.['x-center-id'];
    if (!centerId) return { active: true };
    const isActive = await this.service.isCenterActive(Number(centerId));
    if (!isActive) throw new ForbiddenException('MARKAZ_BLOKLANGAN');
    return { active: true };
  }

  @SuperAdminOnly()
  @Post()
  @ApiOperation({ summary: 'Yangi o\'quv markaz yaratish' })
  create(@Body() dto: CreateEducationCenterDto) {
    return this.service.create(dto);
  }

  @SuperAdminOnly()
  @Get()
  @ApiOperation({ summary: 'Barcha markazlar' })
  findAll() {
    return this.service.findAll();
  }

  @SuperAdminOnly()
  @Get('stats')
  @ApiOperation({ summary: 'Markazlar statistikasi' })
  getStats() {
    return this.service.getStats();
  }

  @Get('my-public-token')
  @ApiOperation({ summary: 'Joriy adminning markaz tokenini qaytarish' })
  async getMyPublicToken(@Req() req?: any) {
    const centerId = req?.center_id || req?.headers?.['x-center-id'];
    if (!centerId) throw new NotFoundException('Markaz topilmadi');
    const token = await this.service.getOrCreatePublicToken(Number(centerId));
    return { token };
  }

  @Public()
  @Get('by-token/:token')
  @ApiOperation({ summary: 'Token orqali markazni topish (public)' })
  findByToken(@Param('token') token: string) {
    return this.service.findByToken(token);
  }

  @Delete('branches/:branchId')
  @ApiOperation({ summary: 'Filialni o\'chirish' })
  async removeBranch(@Param('branchId') branchId: string, @Req() req: any) {
    if (req.user?.principal !== 'super_admin') {
      const b = await this.service.getBranch(Number(branchId));
      ownCenter(req, b.center_id);
    }
    return this.service.removeBranch(Number(branchId));
  }

  @Post(':id/logo')
  @ApiOperation({ summary: 'Markaz logotipini yuklash' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { logo: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('logo', {
    storage: diskStorage({
      destination: (_req: any, _file: any, cb: any) => {
        const folder = 'uploads/centers';
        if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
        cb(null, folder);
      },
      filename: (_req: any, file: any, cb: any) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, `logo-${uniqueSuffix}${extname(file.originalname)}`);
      },
    }),
    limits: { fileSize: 50 * 1024 * 1024 },
    fileFilter: (_req: any, file: any, cb: any) => {
      if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new NotFoundException('Fayl formati qo‘llab-quvvatlanmaydi'), false);
      }
    },
  }))
  async uploadLogo(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Req() req: any) {
    ownCenter(req, id);
    if (!file) throw new NotFoundException('Fayl yuklanmadi');
    return this.service.updateLogo(Number(id), file.filename);
  }

  @Delete(':id/logo')
  @ApiOperation({ summary: 'Markaz logotipini ochirish' })
  async removeLogo(@Param('id') id: string, @Req() req: any) {
    ownCenter(req, id);
    return this.service.updateLogo(Number(id), null);
  }

  @Get('settings/salary-visibility')
  @ApiOperation({ summary: 'Oylik ko\'rinishi sozlamasini olish' })
  async getSalaryVisibility(@Req() req?: any) {
    const centerId = req?.center_id || req?.headers?.['x-center-id'];
    if (!centerId) return { salary_visible: true };
    const center = await this.service.findOne(Number(centerId));
    return { salary_visible: center.salary_visible ?? true };
  }

  @Put('settings/salary-visibility')
  @ApiOperation({ summary: 'Oylik ko\'rinishi sozlamasini yangilash' })
  async updateSalaryVisibility(@Req() req?: any, @Body('salary_visible') salaryVisible?: boolean) {
    const centerId = req?.center_id || req?.headers?.['x-center-id'];
    if (!centerId) throw new NotFoundException('Markaz topilmadi');
    return this.service.updateSalaryVisibility(Number(centerId), salaryVisible ?? true);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Markaz ma\'lumotlari' })
  findOne(@Param('id') id: string, @Req() req: any) {
    ownCenter(req, id);
    return this.service.findOne(Number(id));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Markazni yangilash' })
  update(@Param('id') id: string, @Body() dto: UpdateEducationCenterDto, @Req() req: any) {
    if (req.user?.principal !== 'super_admin') {
      // A center admin edits only its own center's name and contacts; tariff, balance, status and
      // switches belong to the super admin.
      if (req.user?.principal !== 'admin' || Number(req.center_id) !== Number(id)) throw new ForbiddenException('Ruxsat yoʻq');
      const own: UpdateEducationCenterDto = {};
      for (const k of ['name', 'location', 'phone'] as const) if (dto[k] !== undefined) own[k] = dto[k];
      return this.service.update(Number(id), own);
    }
    return this.service.update(Number(id), dto);
  }

  @SuperAdminOnly()
  @Delete(':id')
  @ApiOperation({ summary: 'Markazni o\'chirish' })
  remove(@Param('id') id: string) {
    return this.service.remove(Number(id));
  }

  @SuperAdminOnly()
  @Get(':id/accounts')
  @ApiOperation({ summary: 'Markaz hisoblari (parollari bilan)' })
  accounts(@Param('id') id: string) {
    return this.service.accounts(Number(id));
  }

  @SuperAdminOnly()
  @Post(':id/accounts')
  @ApiOperation({ summary: 'Markazga direktor yoki admin qo\'shish' })
  addAccount(@Param('id') id: string, @Body() body: any) {
    return this.service.saveAccount(Number(id), null, body);
  }

  @SuperAdminOnly()
  @Patch(':id/accounts/:adminId')
  @ApiOperation({ summary: 'Hisob ma\'lumotlari va parolini o\'zgartirish' })
  saveAccount(@Param('id') id: string, @Param('adminId') adminId: string, @Body() body: any) {
    return this.service.saveAccount(Number(id), Number(adminId), body);
  }

  @SuperAdminOnly()
  @Post(':id/extend')
  @ApiOperation({ summary: 'To\'lov kechiksa qo\'shimcha kun berish' })
  extend(@Param('id') id: string, @Body('days') days: number) {
    return this.service.extend(Number(id), Number(days));
  }

  @SuperAdminOnly()
  @Patch(':id/server-cost')
  @ApiOperation({ summary: 'Server xarajatini yangilash' })
  updateServerCost(@Param('id') id: string, @Body('cost') cost: number) {
    return this.service.updateServerCost(Number(id), cost);
  }

  @Post(':id/branches')
  @ApiOperation({ summary: 'Filial qo\'shish' })
  addBranch(@Param('id') id: string, @Body() dto: { name: string; location?: string; phone?: string }, @Req() req: any) {
    ownCenter(req, id);
    return this.service.addBranch(Number(id), dto);
  }

  @Get(':id/branches')
  @ApiOperation({ summary: 'Filiallar ro\'yxati' })
  getBranches(@Param('id') id: string, @Req() req: any) {
    ownCenter(req, id);
    return this.service.getBranches(Number(id));
  }
}

/** Staff of a center reach only their own center; the super admin reaches any. */
function ownCenter(req: any, id: string | number) {
  if (req?.user?.principal === 'super_admin') return;
  if (!req?.center_id || Number(req.center_id) !== Number(id)) throw new ForbiddenException('Ruxsat yoʻq');
}
