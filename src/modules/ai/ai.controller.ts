import { Public } from '../../common/public.decorator';
import {
  Controller,
  Post,
  Get,
  Body,
  Headers,
  HttpCode,
  HttpStatus,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { QueryTypes } from 'sequelize';
import { AssistantService, ChatTurn } from './assistant.service';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AiService } from './ai.service';

@ApiTags('AI')
@Controller('ai')
@ApiBearerAuth()
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly assistant: AssistantService,
    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "AI yordamchi: markaz ma'lumotlari bo'yicha savol-javob (Claude)" })
  async chat(
    @Body('message') message: string,
    @Body('history') history: ChatTurn[],
    @Req() req: any,
  ) {
    // Who is asking, from the verified token; permissions and center name from the database.
    const adminId = Number(req.user?.sub ?? req.user?.id);
    const rows: any[] = await this.sequelize.query(
      `SELECT a.full_name, a.role, a.permissions, c.name AS center_name
         FROM admin a LEFT JOIN education_centers c ON c.id = :center
        WHERE a.id = :id LIMIT 1`,
      { replacements: { id: adminId || 0, center: req.center_id ?? null }, type: QueryTypes.SELECT },
    );
    const a = rows[0];
    if (!a) throw new ForbiddenException('AI yordamchi faqat adminlar uchun');
    let permissions: Record<string, boolean> | null = null;
    try { permissions = a.permissions ? (typeof a.permissions === 'string' ? JSON.parse(a.permissions) : a.permissions) : null; } catch {}
    return this.assistant.chat(message, history, {
      centerId: req.center_id,
      role: a.role,
      permissions,
      adminName: a.full_name,
      centerName: a.center_name,
    });
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'AI dashboard statistikasi' })
  async getDashboard(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getDashboard(token);
  }

  @Get('dashboard/revenue-trend')
  @ApiOperation({ summary: 'Daromad trendi' })
  async getRevenueTrend(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getRevenueTrend(token);
  }

  @Get('dashboard/student-growth')
  @ApiOperation({ summary: "O'quvchilar o'sishi" })
  async getStudentGrowth(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getStudentGrowth(token);
  }

  @Get('dashboard/attendance-trend')
  @ApiOperation({ summary: 'Davomat trendi' })
  async getAttendanceTrend(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getAttendanceTrend(token);
  }

  @Get('dashboard/lead-conversion')
  @ApiOperation({ summary: 'Lead konversiyasi' })
  async getLeadConversion(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getLeadConversion(token);
  }

  @Get('dashboard/monthly-comparison')
  @ApiOperation({ summary: 'Oylik taqqoslash' })
  async getMonthlyComparison(@Req() req: any) {
    const auth = req.headers?.authorization as string;
    const token = auth?.replace('Bearer ', '');
    return this.aiService.getMonthlyComparison(token);
  }

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'AI xizmati holati' })
  async healthCheck() {
    return this.aiService.healthCheck();
  }
}
