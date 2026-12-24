import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import { LeadModel, LeadStatus } from './entities/lead.entity';
import { LeadSourceModel } from '../lead-sources/entities/lead-source.entity';
import { CreateLeadDto, CreatePublicLeadDto, LeadGroupDto } from './dto/lead.dto';
import { UpdateLeadDto } from './dto/lead.dto';
import { ReferralService } from '../referrals/referral.service';
import { IntakeService } from '../intake/intake.service';
import { LeadFlowService } from './lead-flow.service';

/** What may be changed on a lead by hand; everything else follows from trials and groups. */
const EDITABLE = ['first_name', 'last_name', 'phone_number', 'comment', 'courses', 'source_id', 'notes', 'callback_date', 'contacted_at'] as const;

@Injectable()
export class LeadService {
  constructor(
    @InjectModel(LeadModel) private leadModel: typeof LeadModel,
    @InjectModel(LeadSourceModel) private sourceModel: typeof LeadSourceModel,
    private readonly referrals: ReferralService,
    private readonly intake: IntakeService,
    private readonly flow: LeadFlowService,
  ) {}

  async create(dto: CreateLeadDto, center_id: number) {
    return this.leadModel.create({
      ...dto,
      center_id,
      status: LeadStatus.NEW,
    });
  }

  async createPublic(dto: CreatePublicLeadDto, center_id: number) {
    return this.leadModel.create({
      first_name: dto.first_name,
      last_name: dto.last_name,
      phone_number: dto.phone_number,
      comment: dto.comment,
      courses: dto.courses,
      source_id: dto.source_id,
      source_platform: dto.source_platform,
      center_id,
      status: LeadStatus.NEW,
    });
  }

  async findAll(center_id?: number, status?: string, source_id?: number, search?: string, exclude_status?: string) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    if (status) where.status = status;
    if (source_id) where.source_id = source_id;
    if (exclude_status) {
      where.status = { [Op.ne]: exclude_status };
    }
    if (search) {
      where[Op.or] = [
        { first_name: { [Op.iLike]: `%${search}%` } },
        { last_name: { [Op.iLike]: `%${search}%` } },
        { phone_number: { [Op.iLike]: `%${search}%` } },
      ];
    }

    const leads = await this.leadModel.findAll({
      where,
      include: [{ model: LeadSourceModel, attributes: ['id', 'name', 'platform'] }],
      order: [['created_at', 'DESC']],
    });
    const by = await this.referrals.referrers(Number(center_id) || 0, 'lead_id', leads.map((l) => Number(l.id)));
    const at = await this.flow.standing(Number(center_id) || 0, leads.map((l) => l.student_id));
    return leads.map((l) => ({ ...(l.toJSON() as any), referrer: by.get(Number(l.id)) || null, ...(at.get(Number(l.student_id)) || { trial: null, group: null }) }));
  }

  async findOne(id: number) {
    const lead = await this.leadModel.findByPk(id, {
      include: [{ model: LeadSourceModel }],
    });
    if (!lead) throw new NotFoundException('Lead topilmadi');
    return lead;
  }

  /**
   * The stages a person sets: called, interested, not interested, archived. "Trial lesson" and "student"
   * cannot be typed in: a trial in a group and a place in a group make them (registerTrial, enroll).
   */
  async update(id: number, dto: UpdateLeadDto) {
    const lead = await this.findOne(id);
    const updateData: any = {};
    for (const k of EDITABLE) if ((dto as any)[k] !== undefined) updateData[k] = (dto as any)[k] === '' && k !== 'last_name' ? null : (dto as any)[k];
    const to = dto.status && dto.status !== lead.status ? dto.status : undefined;
    let closes = false;
    if (to) {
      if (!Object.values(LeadStatus).includes(to)) throw new BadRequestException('Bunday holat yo‘q');
      const center = Number(lead.center_id);
      const { trial, group } = (await this.flow.standing(center, [lead.student_id])).get(Number(lead.student_id)) || { trial: null, group: null };
      const waits = trial?.status === 'pending';
      if (to === LeadStatus.TRIAL_REGISTERED && !waits) throw new BadRequestException('Sinov darsiga yozish uchun guruh tanlang');
      if (to === LeadStatus.ENROLLED && !group) throw new BadRequestException('O‘quvchi qilish uchun guruhga qo‘shing');
      const open = [LeadStatus.NEW, LeadStatus.CONTACTED, LeadStatus.INTERESTED].includes(to);
      if (waits && open) throw new BadRequestException(`${trial.group} guruhida sinov darsi kutilmoqda. Avval natijasini belgilang yoki bekor qiling`);
      if (group && !waits && lead.status === LeadStatus.ENROLLED && to !== LeadStatus.ARCHIVED) throw new BadRequestException(`Bu odam ${group.name} guruhida o‘qiydi. Holati guruhdan chiqarilganda o‘zgaradi`);
      closes = waits && !open && to !== LeadStatus.ENROLLED && to !== LeadStatus.TRIAL_REGISTERED;
      updateData.status = to;
      if (to === LeadStatus.CONTACTED) updateData.contacted_at = lead.contacted_at || new Date();
    }
    await lead.update(updateData);
    if (closes) {
      await this.intake.drop(Number(lead.center_id), Number(lead.student_id), String(updateData.notes || lead.notes || 'Lid voz kechdi'));
      await this.flow.moved(lead.center_id, [lead.student_id]);
    } else this.referrals.touch(lead.center_id);
    return this.findOne(id);
  }

  async remove(id: number) {
    const lead = await this.findOne(id);
    await lead.destroy();
    this.referrals.touch(lead.center_id);
    return { message: "Lead o'chirildi" };
  }

  /** A trial lesson for this lead: booked where every trial is booked, so it stands in the trial window. */
  async registerTrial(req: any, id: number, dto: LeadGroupDto) {
    const trial = await this.intake.create(req, { ...dto, lead_id: id, referrer_id: undefined });
    return { message: 'Sinov darsiga yozildi', lead: await this.findOne(id), student_id: trial.student.id, group_id: trial.group.id, trial, password: trial.password, created: trial.created };
  }

  /** Into a group: after the trial, or without one. */
  async enroll(req: any, id: number, dto: LeadGroupDto) {
    const row = await this.intake.enroll(req, { ...dto, lead_id: id });
    return { message: 'Guruhga qo‘shildi', lead: await this.findOne(id), student: row.student, group: row.group, password: row.password, created: row.created };
  }

  async getStats(center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    const total = await this.leadModel.count({ where });
    const byStatus: any = {};
    for (const status of Object.values(LeadStatus)) {
      byStatus[status] = await this.leadModel.count({ where: { ...where, status } });
    }
    return { total, ...byStatus };
  }
}
