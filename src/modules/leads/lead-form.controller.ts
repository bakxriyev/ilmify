import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, HttpException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectConnection, InjectModel } from '@nestjs/sequelize';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { readdirSync } from 'fs';
import { join } from 'path';
import { Public } from '../../common/public.decorator';
import { LeadModel, LeadStatus } from './entities/lead.entity';
import { ReferralService } from '../referrals/referral.service';

const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tiny in-memory throttle: at most `max` posts per `windowMs` for one key. */
class Throttle {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    }
    return true;
  }
}

/**
 * Public registration form ("ariza qoldirish"): the page loads the center's branches and
 * courses with one call and posts a lead with one call. Nothing here needs a login; the
 * center is found by its public lead token.
 */
@ApiTags('Lead form')
@Controller('lead-form')
export class LeadFormController {
  private perIp = new Throttle(15, 10 * 60 * 1000);
  private perPhone = new Throttle(1, 10 * 60 * 1000);

  constructor(
    @InjectConnection() private readonly db: Sequelize,
    @InjectModel(LeadModel) private readonly leadModel: typeof LeadModel,
    private readonly referrals: ReferralService,
  ) {}

  private async centerOf(token: string) {
    if (!TOKEN_RE.test(String(token || ''))) throw new NotFoundException('Markaz topilmadi');
    const rows: any[] = await this.db.query(
      `SELECT id, name, logo FROM education_centers WHERE public_lead_token = CAST(:t AS UUID) AND is_active = TRUE`,
      { replacements: { t: token }, type: QueryTypes.SELECT },
    );
    if (!rows[0]) throw new NotFoundException('Markaz topilmadi');
    return rows[0] as { id: number; name: string; logo: string | null };
  }

  @Public()
  @Get(':token')
  @ApiOperation({ summary: 'Ariza formasi uchun markaz, filial va kurslar (public)' })
  async info(@Param('token') token: string, @Query('ref') ref?: string) {
    const c = await this.centerOf(token);
    const branches: any[] = await this.db.query(
      `SELECT id, name, location FROM center_branches WHERE center_id = :c ORDER BY is_main DESC, sort_order ASC, id ASC`,
      { replacements: { c: c.id }, type: QueryTypes.SELECT },
    );
    const courses: any[] = await this.db.query(
      `SELECT id, name FROM courses WHERE center_id = :c ORDER BY id ASC`,
      { replacements: { c: c.id }, type: QueryTypes.SELECT },
    );
    // This center's own photos: uploads/centers/slides/<center id>/ (none = no slider on the page).
    let slides: string[] = [];
    try {
      slides = readdirSync(join(process.cwd(), 'uploads', 'centers', 'slides', String(c.id)))
        .filter((f) => /\.(webp|jpe?g|png)$/i.test(f))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map((f) => `slides/${c.id}/${f}`);
    } catch {
      slides = [];
    }
    const by = ref ? await this.referrals.byCode(Number(c.id), ref).catch(() => null) : null;
    // Only the first name: the page is public.
    return { name: c.name, logo: c.logo, branches, courses, slides, invited_by: by?.first_name || null };
  }

  @Public()
  @Post(':token')
  @HttpCode(201)
  @ApiOperation({ summary: 'Ariza qoldirish (public): ism, telefon, kurs, filial, izoh' })
  async submit(@Param('token') token: string, @Body() body: any, @Req() req: any) {
    const c = await this.centerOf(token);
    // Hidden "website" field: only bots fill it. Pretend success so they learn nothing.
    if (body?.website) return { ok: true };

    const full = String(body?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (full.length < 2) throw new BadRequestException('Ism va familiyani kiriting');
    const digits = String(body?.phone ?? '').replace(/\D/g, '');
    const national = digits.startsWith('998') && digits.length === 12 ? digits.slice(3) : digits;
    if (!/^\d{9}$/.test(national)) throw new BadRequestException("Telefon raqam noto'g'ri. Masalan: 90 123 45 67");
    const phone = `+998${national}`;
    const comment = String(body?.comment ?? '').trim().slice(0, 250);

    let branchId: number | null = null;
    if (body?.branch_id != null && body.branch_id !== '') {
      const rows: any[] = await this.db.query(
        `SELECT id FROM center_branches WHERE id = :b AND center_id = :c`,
        { replacements: { b: Number(body.branch_id) || 0, c: c.id }, type: QueryTypes.SELECT },
      );
      if (!rows[0]) throw new BadRequestException("Filial noto'g'ri");
      branchId = Number(rows[0].id);
    }
    let courseName: string | null = null;
    if (body?.course_id != null && body.course_id !== '') {
      const rows: any[] = await this.db.query(
        `SELECT name FROM courses WHERE id = :k AND center_id = :c`,
        { replacements: { k: Number(body.course_id) || 0, c: c.id }, type: QueryTypes.SELECT },
      );
      if (!rows[0]) throw new BadRequestException("Kurs noto'g'ri");
      courseName = String(rows[0].name);
    }

    // Throttle only well-formed posts, so an office sharing one IP is not locked out by typos.
    // nginx appends the real client address last in X-Forwarded-For.
    const ip = String(req?.headers?.['x-forwarded-for'] || req?.ip || 'x').split(',').pop()!.trim();
    if (!this.perIp.allow(ip)) throw new HttpException("Juda ko'p urinish. Birozdan so'ng qayta urinib ko'ring", 429);

    // The same person pressing the button twice must not create two leads.
    if (!this.perPhone.allow(`${c.id}:${phone}`)) return { ok: true };

    // Lead source (admin: Lid manbalari): the link's `source` is the source's code.
    const code = String(body?.source ?? '').replace(/[^\w.-]/g, '').slice(0, 60);
    let sourceId: number | null = null;
    if (code) {
      const rows: any[] = await this.db.query(
        `SELECT id FROM lead_sources WHERE code = :s AND center_id = :c`,
        { replacements: { s: code, c: c.id }, type: QueryTypes.SELECT },
      );
      if (rows[0]) sourceId = Number(rows[0].id);
    }
    const [first, ...rest] = full.split(' ');
    const lead = await this.leadModel.create({
      center_id: c.id,
      branch_id: branchId,
      first_name: first,
      last_name: rest.join(' ') || '-',
      phone_number: phone,
      comment: comment || null,
      courses: courseName,
      source_id: sourceId,
      source_platform: code || 'form',
      status: LeadStatus.NEW,
    } as any);
    // A student's own link: whose friend this is (kept in the referrals of the center).
    if (body?.ref) await this.referrals.fromLead(Number(c.id), body.ref, Number(lead.id));
    return { ok: true };
  }
}
