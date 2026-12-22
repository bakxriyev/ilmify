import { Injectable, NotFoundException, ConflictException, ForbiddenException, BadRequestException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/sequelize';
import { EducationCenterModel } from './entities/education-center.entity';
import { CenterBranchModel } from './entities/center-branch.entity';
import { forgetBranches } from '../../common/branch-cache';
import { purgeCenter } from './center-purge';
import { readPasswords, rememberPassword } from '../../common/password-vault';
import { TariffModel } from '../tariffs/entities/tariff.entity';
import { TariffService } from '../tariffs/tariff.service';
import { AdminModel } from '../admin/model/admin.entity';
import { StudentModel } from '../students/model/student.entity';
import { TeacherModel } from '../teachers/model/teacher.model';
import { ParentModel } from '../parents/entities/parent.entity';
import { GroupModel } from '../groups/model/group.entity';
import { ChatRoomModel } from '../chat/entities/chat-room.entity';
import { ChatMessageModel } from '../chat/entities/chat-message.entity';
import { MessageStatusModel } from '../chat/entities/message-status.entity';
import { CreateEducationCenterDto } from './dto/create-education-center.dto';
import { UpdateEducationCenterDto } from './dto/update-education-center.dto';
import * as bcrypt from 'bcrypt';
import { Op } from 'sequelize';

import { FeaturesService } from '../features/features.service';
export interface AccountInput {
  full_name?: string;
  phone_number?: string;
  email?: string;
  password?: string;
  role?: 'director' | 'admin';
}

@Injectable()
export class EducationCenterService implements OnModuleInit {
  constructor(
    @InjectModel(EducationCenterModel) private centerModel: typeof EducationCenterModel,
    @InjectModel(CenterBranchModel) private branchModel: typeof CenterBranchModel,
    @InjectModel(TariffModel) private tariffModel: typeof TariffModel,
    private tariffService: TariffService,
    @InjectModel(AdminModel) private adminModel: typeof AdminModel,
    @InjectModel(StudentModel) private studentModel: typeof StudentModel,
    @InjectModel(TeacherModel) private teacherModel: typeof TeacherModel,
    @InjectModel(ParentModel) private parentModel: typeof ParentModel,
    @InjectModel(GroupModel) private groupModel: typeof GroupModel,
    @InjectModel(ChatRoomModel) private chatRoomModel: typeof ChatRoomModel,
    @InjectModel(ChatMessageModel) private chatMessageModel: typeof ChatMessageModel,
    @InjectModel(MessageStatusModel) private messageStatusModel: typeof MessageStatusModel,
  ) {}

  async onModuleInit() {
    const centers = await this.centerModel.findAll({ where: { public_lead_token: null } });
    for (const center of centers) {
      const crypto = await import('crypto');
      center.public_lead_token = crypto.randomUUID();
      await center.save();
    }
    if (centers.length > 0) {
      console.log(`${centers.length} ta markazga public_lead_token yaratildi`);
    }
  }

  // Har kuni 00:00 da muddati o'tgan markazlarni inactive qilish
  @Cron('0 0 * * *')
  async deactivateExpiredCenters() {
    const now = new Date();
    const expired = await this.centerModel.findAll({
      where: {
        is_active: true,
        [Op.or]: [
          { trial_ends_at: { [Op.ne]: null, [Op.lte]: now }, tariff_id: null },
          { tariff_ends_at: { [Op.ne]: null, [Op.lte]: now } },
        ],
      },
    });
    for (const c of expired) {
      await c.update({ is_active: false });
    }
    if (expired.length > 0) {
      console.log(`${expired.length} ta markaz muddati tugagani uchun bloklandi`);
    }
  }

  async create(dto: CreateEducationCenterDto) {
    const existing = await this.centerModel.findOne({ where: { name: dto.name } });
    if (existing) throw new ConflictException('Bunday nomli markaz mavjud');

    let tariff: TariffModel | null = null;
    let tariff_price = 0;
    let tariff_ends_at: Date | null = null;
    const now = new Date();

    if (dto.tariff_id) {
      tariff = await this.tariffModel.findByPk(dto.tariff_id);
      if (!tariff) throw new NotFoundException('Tarif topilmadi');
      const months = dto.tariff_duration || 1;
      tariff_price = this.tariffService.calculatePrice(tariff, months);
      tariff_ends_at = new Date(now);
      tariff_ends_at.setMonth(tariff_ends_at.getMonth() + months);
    }

    // BETA: 7 kunlik trial (faqat tarif tanlanmagan bo'lsa)
    const trial_ends_at = dto.tariff_id ? null : (() => {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      return d;
    })();

    const center = await this.centerModel.create({
      name: dto.name,
      location: dto.location,
      phone: dto.phone,
      is_active: dto.is_active ?? true,
      tariff_id: tariff?.id || null,
      tariff_duration: dto.tariff_duration || null,
      tariff_price: tariff_price > 0 ? tariff_price : null,
      tariff_started_at: tariff ? now : null,
      tariff_ends_at,
      trial_ends_at,
      call_center_enabled: false,
      features: FeaturesService.clean(dto.features),
    });

    if (dto.admin) {
      const hashed = await bcrypt.hash(dto.admin.password, 10);
      const director = await this.adminModel.create({
        full_name: `${dto.admin.first_name} ${dto.admin.last_name}`,
        email: dto.admin.email,
        phone_number: dto.admin.phone_number,
        password: hashed,
        role: 'director',
        center_id: center.id,
      });
      await rememberPassword(this.adminModel.sequelize, director.id, dto.admin.password);
    }

    return this.findOne(center.id);
  }

  async update(id: number, dto: UpdateEducationCenterDto) {
    const center = await this.centerModel.findByPk(id);
    if (!center) throw new NotFoundException('Markaz topilmadi');

    const updateData: any = { ...dto };
    if (dto.features !== undefined) {
      // Merge: unknown flags (e.g. "demo") stay, the known ones are validated.
      updateData.features = { ...((center.features as any) || {}), ...FeaturesService.clean(dto.features) };
    }

    // Agar tariff o'zgartirilsa, narx va muddatni qayta hisoblash
    if (dto.tariff_id && dto.tariff_id !== center.tariff_id) {
      const tariff = await this.tariffModel.findByPk(dto.tariff_id);
      if (!tariff) throw new NotFoundException('Tarif topilmadi');
      const months = dto.tariff_duration || center.tariff_duration || 1;
      updateData.tariff_price = this.tariffService.calculatePrice(tariff, months);
      updateData.tariff_duration = months;
      updateData.tariff_started_at = new Date();
      const endsAt = new Date();
      endsAt.setMonth(endsAt.getMonth() + months);
      updateData.tariff_ends_at = endsAt;
      // Tarif tanlangan bo'lsa trial muddati kerak emas
      updateData.trial_ends_at = null;
    } else if (dto.tariff_duration && dto.tariff_duration !== center.tariff_duration) {
      // Faqat muddat o'zgartirilsa
      const tariff = await this.tariffModel.findByPk(center.tariff_id);
      if (tariff) {
        updateData.tariff_price = this.tariffService.calculatePrice(tariff, dto.tariff_duration);
        updateData.tariff_duration = dto.tariff_duration;
        const startsAt = center.tariff_started_at || new Date();
        const endsAt = new Date(startsAt);
        endsAt.setMonth(endsAt.getMonth() + dto.tariff_duration);
        updateData.tariff_ends_at = endsAt;
      }
    }

    await center.update(updateData);

    // Agar direktor paroli o'zgartirilsa
    if (dto.director_password || dto.director_full_name || dto.director_email || dto.director_phone) {
      const director = await this.adminModel.findOne({ where: { center_id: id, role: 'director' } });
      if (director) {
        const directorUpdate: any = {};
        if (dto.director_password) {
          directorUpdate.password = await bcrypt.hash(dto.director_password, 10);
        }
        if (dto.director_full_name) directorUpdate.full_name = dto.director_full_name;
        if (dto.director_email) directorUpdate.email = dto.director_email;
        if (dto.director_phone) directorUpdate.phone_number = dto.director_phone;
        await director.update(directorUpdate);
        if (dto.director_password) await rememberPassword(this.adminModel.sequelize, director.id, dto.director_password);
      }
    }

    return this.findOne(id);
  }

  async findAll() {
    const centers = await this.centerModel.findAll({
      order: [['created_at', 'DESC']],
      include: [
        { model: CenterBranchModel, as: 'branches' },
        { model: TariffModel },
      ],
    });

    const result = [];
    for (const c of centers) {
      const [students, teachers, groups] = await Promise.all([
        this.studentModel.count({ where: { center_id: c.id } }),
        this.teacherModel.count({ where: { center_id: c.id } }),
        this.groupModel.count({ where: { center_id: c.id } }),
      ]);
      result.push({
        ...c.toJSON(),
        student_count: students,
        teacher_count: teachers,
        group_count: groups,
      });
    }
    return result;
  }

  async findOne(id: number) {
    const center = await this.centerModel.findByPk(id, {
      include: [
        { model: CenterBranchModel, as: 'branches' },
        { model: TariffModel },
      ],
    });
    if (!center) throw new NotFoundException('Markaz topilmadi');

    const [students, teachers, groups, admins] = await Promise.all([
      this.studentModel.count({ where: { center_id: id } }),
      this.teacherModel.count({ where: { center_id: id } }),
      this.groupModel.count({ where: { center_id: id } }),
      this.adminModel.count({ where: { center_id: id } }),
    ]);

    return { ...center.toJSON(), student_count: students, teacher_count: teachers, group_count: groups, admin_count: admins };
  }

  async findByToken(token: string) {
    // Public route: a malformed token is "not found", never a database error.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(token || ''))) {
      throw new NotFoundException('Markaz topilmadi yoki bloklangan');
    }
    const center = await this.centerModel.findOne({
      where: { public_lead_token: token, is_active: true },
      attributes: ['id', 'name', 'public_lead_token'],
    });
    if (!center) throw new NotFoundException('Markaz topilmadi yoki bloklangan');
    return center;
  }

  async remove(id: number) {
    await this.findOne(id);
    // All or nothing: a failure leaves the center exactly as it was.
    await this.centerModel.sequelize.transaction((t) => purgeCenter(this.centerModel.sequelize, id, t));
    forgetBranches(id);
    return { message: 'Markaz va unga bog\'liq barcha ma\'lumotlar o\'chirildi' };
  }

  /** Extra days for a center that pays late: the term moves on and the center is opened again. */
  async extend(id: number, days: number) {
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new BadRequestException('Kunlar soni 1 dan 365 gacha butun son bo\'lsin');
    }
    const center = await this.centerModel.findByPk(id);
    if (!center) throw new NotFoundException('Markaz topilmadi');
    const field = center.tariff_ends_at ? 'tariff_ends_at' : center.trial_ends_at ? 'trial_ends_at' : null;
    if (!field) throw new BadRequestException('Bu markazda muddat belgilanmagan, avval tarif tanlang');
    // An expired term is counted from today, a running one from its end.
    const ends = new Date(Math.max(new Date(center[field]).getTime(), Date.now()));
    ends.setDate(ends.getDate() + days);
    await center.update({ [field]: ends, is_active: true });
    return this.findOne(id);
  }

  /* ------------------------------------------------------ the center's accounts */

  /** Every sign-in of a center with its password (when a readable copy exists). Super admin only. */
  async accounts(centerId: number) {
    await this.findOne(centerId);
    const rows = await this.adminModel.findAll({ where: { center_id: centerId }, order: [['id', 'ASC']] });
    const passwords = await readPasswords(this.adminModel.sequelize, rows.map((a) => Number(a.id)));
    return rows
      .map((a) => ({
        id: Number(a.id),
        full_name: a.full_name,
        phone_number: a.phone_number,
        email: a.email || '',
        // Old director accounts have the role "admin" and no permission list.
        role: a.role === 'admin' && a.permissions ? 'admin' : 'director',
        password: passwords.get(Number(a.id)) ?? null,
      }))
      .sort((a, b) => Number(b.role === 'director') - Number(a.role === 'director') || a.id - b.id);
  }

  async saveAccount(centerId: number, adminId: number | null, dto: AccountInput) {
    await this.findOne(centerId);
    let account: AdminModel | null = null;
    if (adminId) {
      account = await this.adminModel.findOne({ where: { id: adminId, center_id: centerId } });
      if (!account) throw new NotFoundException('Hisob topilmadi');
    }

    const data: any = {};
    if (dto.full_name !== undefined || !account) {
      data.full_name = String(dto.full_name || '').trim();
      if (!data.full_name) throw new BadRequestException('Ism familiyani kiriting');
    }
    if (dto.email !== undefined) data.email = String(dto.email).trim();
    if (dto.phone_number !== undefined || !account) {
      let digits = String(dto.phone_number || '').replace(/\D/g, '');
      if (digits.length === 9) digits = `998${digits}`;
      if (digits.length < 9 || digits.length > 15) throw new BadRequestException('Telefon raqamni toʻliq kiriting');
      const changed = !account || digits !== String(account.phone_number).replace(/\D/g, '');
      if (changed) {
        // The number is the sign-in name, so two accounts may not share it.
        const [taken] = await this.adminModel.sequelize.query(
          `SELECT 1 FROM admin WHERE regexp_replace(phone_number, '\\D', '', 'g') = :digits AND id <> :id LIMIT 1`,
          { replacements: { digits, id: adminId || 0 } },
        );
        if ((taken as unknown[]).length) throw new ConflictException('Bu telefon raqam boshqa hisobda band');
        data.phone_number = `+${digits}`;
      }
    }
    const password = dto.password ? String(dto.password) : '';
    if (!account && !password) throw new BadRequestException('Parolni kiriting');
    if (password) {
      if (password.length < 6) throw new BadRequestException('Parol kamida 6 belgi boʻlsin');
      data.password = await bcrypt.hash(password, 10);
    }

    if (account) {
      await account.update(data);
    } else {
      const director = dto.role !== 'admin';
      account = await this.adminModel.create({
        email: '',
        ...data,
        center_id: centerId,
        role: director ? 'director' : 'admin',
        // A new admin sees nothing until the director ticks the sections.
        permissions: director ? null : JSON.stringify({ dashboard: false }),
      });
    }
    if (password) await rememberPassword(this.adminModel.sequelize, account.id, password);
    return this.accounts(centerId);
  }

  async getStats() {
    const [centers, totalStudents, totalTeachers, totalParents, totalGroups] = await Promise.all([
      this.centerModel.findAll({ include: [{ model: TariffModel }] }),
      this.studentModel.count(),
      this.teacherModel.count(),
      this.parentModel.count(),
      this.groupModel.count(),
    ]);

    const total = centers.length;
    const active = centers.filter(c => c.is_active).length;
    const totalBalance = centers.reduce((s, c) => s + Number(c.balance || 0), 0);

    // Moliyaviy statistika
    let totalIncome = 0;
    const tariffIncome: Record<string, number> = {};

    for (const c of centers) {
      if (c.tariff_price && c.tariff_id) {
        const price = Number(c.tariff_price);
        totalIncome += price;
        const name = c.tariff?.name || 'Noma\'lum';
        tariffIncome[name] = (tariffIncome[name] || 0) + price;
      }
    }

    // Server xarajati (barcha markazlardagi server_cost yig'indisi)
    const serverCost = centers.reduce((s, c) => s + Number(c.server_cost || 0), 0);

    const centerStats = await Promise.all(centers.map(async (c) => {
      const [s, t, g] = await Promise.all([
        this.studentModel.count({ where: { center_id: c.id } }),
        this.teacherModel.count({ where: { center_id: c.id } }),
        this.groupModel.count({ where: { center_id: c.id } }),
      ]);
      return {
        id: c.id, name: c.name, students: s, teachers: t, groups: g, is_active: c.is_active,
        tariff: c.tariff ? { id: c.tariff.id, name: c.tariff.name } : null,
        trial_ends_at: c.trial_ends_at,
        tariff_ends_at: c.tariff_ends_at,
        tariff_price: c.tariff_price,
      };
    }));

    return {
      total_centers: total,
      active_centers: active,
      total_balance: totalBalance,
      total_students: totalStudents,
      total_teachers: totalTeachers,
      total_parents: totalParents,
      total_groups: totalGroups,
      total_income: totalIncome,
      server_cost: serverCost,
      net_profit: totalIncome - serverCost,
      tariff_income: tariffIncome,
      centers: centerStats,
    };
  }

  async addBranch(centerId: number, dto: { name: string; location?: string; phone?: string }) {
    await this.findOne(centerId);
    const created = await this.branchModel.create({ center_id: centerId, ...dto });
    forgetBranches(centerId);
    return created;
  }

  async getBranches(centerId: number) {
    return this.branchModel.findAll({ where: { center_id: centerId } });
  }

  async getBranch(branchId: number) {
    const branch = await this.branchModel.findByPk(branchId);
    if (!branch) throw new NotFoundException('Filial topilmadi');
    return branch;
  }

  async removeBranch(branchId: number) {
    const branch = await this.branchModel.findByPk(branchId);
    if (!branch) throw new NotFoundException('Filial topilmadi');
    await branch.destroy();
    forgetBranches(Number(branch.center_id));
    return { message: 'Filial o\'chirildi' };
  }

  async getOrCreatePublicToken(centerId: number): Promise<string> {
    const center = await this.centerModel.findByPk(centerId, { attributes: ['id', 'public_lead_token'] });
    if (!center) throw new NotFoundException('Markaz topilmadi');
    if (!center.public_lead_token) {
      const crypto = await import('crypto');
      center.public_lead_token = crypto.randomUUID();
      await center.save();
    }
    return center.public_lead_token;
  }

  async isCenterActive(centerId: number): Promise<boolean> {
    try {
      const center = await this.centerModel.findByPk(centerId, { attributes: ['is_active', 'trial_ends_at', 'tariff_ends_at'] });
      if (!center) return false;
      if (!center.is_active) return false;
      const now = new Date();
      if (center.trial_ends_at && now > center.trial_ends_at && !center.tariff_ends_at) return false;
      if (center.tariff_ends_at && now > center.tariff_ends_at) return false;
      return true;
    } catch {
      return true;
    }
  }

  async checkAndEnforceTrial(centerId: number): Promise<void> {
    const center = await this.centerModel.findByPk(centerId);
    if (!center) return;
    if (!center.is_active) return;
    const now = new Date();
    // Trial tugagan va tarif yo'q → bloklash
    if (center.trial_ends_at && now > center.trial_ends_at && !center.tariff_id) {
      await center.update({ is_active: false });
      return;
    }
    // Tarif muddati tugagan → bloklash
    if (center.tariff_ends_at && now > center.tariff_ends_at) {
      await center.update({ is_active: false });
    }
  }

  async getStudentLimit(centerId: number): Promise<number> {
    const center = await this.centerModel.findByPk(centerId, {
      include: [{ model: TariffModel }],
    });
    if (!center || !center.tariff) return 999999; // BETA: cheksiz
    return center.tariff.student_max;
  }

  async updateLogo(id: number, filename: string | null) {
    const center = await this.centerModel.findByPk(id);
    if (!center) throw new NotFoundException('Markaz topilmadi');
    await center.update({ logo: filename });
    return this.findOne(id);
  }

  async updateServerCost(centerId: number, cost: number) {
    const center = await this.centerModel.findByPk(centerId);
    if (!center) throw new NotFoundException('Markaz topilmadi');
    await center.update({ server_cost: cost });
    return { server_cost: cost };
  }

  async updateSalaryVisibility(centerId: number, salaryVisible: boolean) {
    const center = await this.centerModel.findByPk(centerId);
    if (!center) throw new NotFoundException('Markaz topilmadi');
    await center.update({ salary_visible: salaryVisible });
    return { salary_visible: salaryVisible };
  }

  async checkStudentLimit(centerId: number): Promise<void> {
    const limit = await this.getStudentLimit(centerId);
    const count = await this.studentModel.count({ where: { center_id: centerId } });
    if (count >= limit) {
      throw new ForbiddenException(`Talabalar soni cheklangan (maks: ${limit})`);
    }
  }
}
