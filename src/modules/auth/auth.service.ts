import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { StudentModel } from '../students/model/student.entity';
import { UserDeviceModel } from '../user_device/entities/user_device.entity';
import {
  StudentLoginDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  RefreshTokenDto,
} from './dto/auth.dto';
import { RedisService } from '../../services/redis.service';
import { LoginResponse } from './dto/loginResponce';
import { GroupModel } from '../groups/model/group.entity';
import { TeacherModel } from '../teachers/model/teacher.model';
import { LevelModel } from '../level/model/level.entity';
import { EducationCenterModel } from '../education-centers/entities/education-center.entity';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(StudentModel)
    private studentModel: typeof StudentModel,
    
    @InjectModel(UserDeviceModel)
    private userDeviceModel: typeof UserDeviceModel,
    
    private jwtService: JwtService,
    private redisService: RedisService,
  ) {}

  private readonly ACCESS_TOKEN_EXPIRY = '30m';
  private readonly REFRESH_TOKEN_EXPIRY = '7d';

  /**
   * LOGIN - HAR SAFAR YANGI DEVICE YARATISH
   */
 async login(
  loginDto: StudentLoginDto & { 
    deviceInfo?: string;
    ipAddress?: string;
  }
): Promise<LoginResponse> {
  const { phone_number, password, deviceInfo, ipAddress } = loginDto;

  console.log(`\n========== LOGIN START ==========`);
  console.log(`Phone: ${phone_number}`);

  // 1. Student topish (isActive ni ham olish uchun)
  const student = await this.studentModel.findOne({
    where: { phone_number },
    include: [
      {
        model: GroupModel,
        include: [
          { model: TeacherModel, as: 'mainTeacher', attributes: { exclude: ['password'] } },
          { model: TeacherModel, as: 'supportTeacher', attributes: { exclude: ['password'] } },
          { model: LevelModel, as: 'level' }
        ]
      },
      { model: EducationCenterModel }
    ],
    attributes: { exclude: ['password'] } // isActive bu yerda bor
  });

  if (!student) {
    console.log(`ERROR: Student not found`);
    throw new UnauthorizedException('Telefon raqami yoki parol noto\'g\'ri');
  }

  console.log(`Student found: ID ${student.id}`);
  console.log(`Student isActive: ${student.isActive}`);

  // 2. Aktivatsiya holatini tekshirish
  if (!student.isActive) {
    console.log(`ERROR: Student not activated`);
    throw new UnauthorizedException('Akkount aktivlashtirilmagan. Iltimos, akkountingizni aktivlashtiring');
  }

  // 3. Parol tekshirish
  const studentWithPassword = await this.studentModel.findByPk(student.id, { 
    attributes: ['password'] 
  });
  
  if (password !== studentWithPassword.password) {
    console.log(`ERROR: Password mismatch`);
    throw new UnauthorizedException('Telefon raqami yoki parol noto\'g\'ri');
  }

  console.log(`Password verified ✓`);

  return this.startSession(student, deviceInfo, ipAddress);
}

/**
 * Signs a student in from the center's Telegram web app: Telegram signs the launch data with the
 * bot's token, and the Telegram user must have signed in to that bot first (by sharing their own
 * contact or with the app password), so no password is asked again.
 */
async loginWithTelegram(centerId: number, initData: string, deviceInfo?: string, ipAddress?: string): Promise<LoginResponse> {
  const params = new URLSearchParams(String(initData || ''));
  const hash = params.get('hash');
  if (!hash || !centerId) throw new UnauthorizedException('Telegram maʼlumoti topilmadi');
  const [bot]: any[] = await this.studentModel.sequelize!.query(
    `SELECT bot_token FROM telegram_bots WHERE center_id = :c AND is_active = true AND COALESCE(bot_token, '') <> '' LIMIT 1`,
    { replacements: { c: centerId }, type: 'SELECT' as any },
  );
  if (!bot?.bot_token) throw new UnauthorizedException('Markaz boti ulanmagan');
  const check = [...params.entries()].filter(([k]) => k !== 'hash').sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(String(bot.bot_token)).digest();
  const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
  if (expected.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hash))) {
    throw new UnauthorizedException('Telegram imzosi notoʻgʻri');
  }
  const authDate = Number(params.get('auth_date')) || 0;
  if (Date.now() / 1000 - authDate > 24 * 3600) throw new UnauthorizedException('Telegram maʼlumoti eskirgan, ilovani qayta oching');
  let tgUser: any = null;
  try {
    tgUser = JSON.parse(params.get('user') || 'null');
  } catch {
    tgUser = null;
  }
  if (!tgUser?.id) throw new UnauthorizedException('Telegram foydalanuvchisi topilmadi');
  const [chat]: any[] = await this.studentModel.sequelize!.query(
    `SELECT student_id, parent_id, teacher_id FROM telegram_chats WHERE center_id = :c AND chat_id = :id
      AND (student_id IS NOT NULL OR parent_id IS NOT NULL OR teacher_id IS NOT NULL) ORDER BY id LIMIT 1`,
    { replacements: { c: centerId, id: tgUser.id }, type: 'SELECT' as any },
  );
  if (chat?.teacher_id) {
    // A teacher signed in to the bot: the same 7-day teacher token the teacher login gives.
    const [t]: any[] = await this.studentModel.sequelize!.query(
      `SELECT t.id, t.first_name, t.last_name, t.phone_number, t.gmail, t.photo, t.teacher_type, t.center_id, ec.name AS center_name, ec.logo AS center_logo
         FROM teachers t LEFT JOIN education_centers ec ON ec.id = t.center_id WHERE t.id = :id AND t.center_id = :c`,
      { replacements: { id: chat.teacher_id, c: centerId }, type: 'SELECT' as any },
    );
    if (!t) throw new UnauthorizedException('Ustoz topilmadi');
    const access_token = require('jsonwebtoken').sign(
      { sub: t.id, id: t.id, type: 'teacher', phone_number: t.phone_number },
      require('../../config/secrets').jwtSecret(),
      { expiresIn: '7d' },
    );
    const { center_name, center_logo, ...teacher } = t;
    return { role: 'teacher', access_token, teacher: { ...teacher, center: { id: t.center_id, name: center_name, logo: center_logo } } } as any;
  }
  if (chat?.parent_id) {
    // A parent signed in to the bot: the same 7-day parent token the parent login gives.
    const [p]: any[] = await this.studentModel.sequelize!.query(
      `SELECT id, first_name, last_name, phone_number, photo FROM parents WHERE id = :id`,
      { replacements: { id: chat.parent_id }, type: 'SELECT' as any },
    );
    if (!p) throw new UnauthorizedException('Ota-ona topilmadi');
    const access_token = require('jsonwebtoken').sign(
      { sub: p.id, id: p.id, type: 'parent', phone_number: p.phone_number },
      require('../../config/secrets').jwtSecret(),
      { expiresIn: '7d' },
    );
    return { role: 'parent', access_token, parent: { id: p.id, first_name: p.first_name, last_name: p.last_name, phone_number: p.phone_number, photo: p.photo } } as any;
  }
  if (!chat?.student_id) throw new UnauthorizedException('Avval botda /start bosib, raqamingizni yuboring');
  const student = await this.studentModel.findOne({
    where: { id: chat.student_id, center_id: centerId } as any,
    include: [
      {
        model: GroupModel,
        include: [
          { model: TeacherModel, as: 'mainTeacher', attributes: { exclude: ['password'] } },
          { model: TeacherModel, as: 'supportTeacher', attributes: { exclude: ['password'] } },
          { model: LevelModel, as: 'level' },
        ],
      },
      { model: EducationCenterModel },
    ],
    attributes: { exclude: ['password'] },
  });
  if (!student) throw new UnauthorizedException('Oʻquvchi topilmadi');
  if (!student.isActive) throw new UnauthorizedException('Akkount aktivlashtirilmagan');
  return { role: 'student', ...(await this.startSession(student, deviceInfo || 'Telegram web app', ipAddress)) } as any;
}

/** A new device session with fresh tokens; earlier sessions of the student end (one device at a time). */
private async startSession(student: any, deviceInfo?: string, ipAddress?: string): Promise<LoginResponse> {
  // ========== HAR SAFAR YANGI DEVICE YARATISH ==========
  const NEW_DEVICE_ID = crypto.randomUUID();
  const NEW_JTI = crypto.randomUUID();

  console.log(`\n--- CREATING NEW SESSION ---`);
  console.log(`NEW Device ID: ${NEW_DEVICE_ID}`);
  console.log(`NEW JTI: ${NEW_JTI}`);

  // 4. Eski sessionlarni topish
  const oldSessions = await this.userDeviceModel.findAll({
    where: { 
      user_type: 'student', 
      user_id: student.id, 
      is_active: true 
    }
  });

  console.log(`\n--- CLEANING OLD SESSIONS ---`);
  console.log(`Found ${oldSessions.length} old active sessions`);

  // 5. Eski sessionlarning refresh tokenlarini o'chirish
  for (const oldSession of oldSessions) {
    const redisKey = `refresh:student:${student.id}:${oldSession.jti}`;
    await this.redisService.del(redisKey);
    console.log(`  ✓ Deleted redis: ${redisKey}`);
  }

  // 6. Eski sessionlarni deactivate qilish
  if (oldSessions.length > 0) {
    await this.userDeviceModel.update(
      { is_active: false },
      { 
        where: { 
          user_type: 'student', 
          user_id: student.id, 
          is_active: true 
        } 
      }
    );
    console.log(`  ✓ Deactivated ${oldSessions.length} old sessions`);
  }

  // 7. YANGI session yaratish
  const newSession = await this.userDeviceModel.create({
    user_type: 'student',
    user_id: student.id,
    student_id: student.id,
    device_id: NEW_DEVICE_ID,
    device_info: deviceInfo || null,
    ip_address: ipAddress || null,
    jti: NEW_JTI,
    last_active: new Date(),
    is_active: true,
  });

  console.log(`\n--- NEW SESSION CREATED ---`);
  console.log(`Session DB ID: ${newSession.id}`);
  console.log(`Device ID: ${newSession.device_id}`);
  console.log(`JTI: ${newSession.jti}`);
  console.log(`Is Active: ${newSession.is_active}`);

  // 8. Tokenlar yaratish
  const access_token = this.jwtService.sign({
    sub: student.id,
    type: 'student',
    jti: NEW_JTI,
    deviceId: NEW_DEVICE_ID,
    phone_number: student.phone_number,
  }, { expiresIn: this.ACCESS_TOKEN_EXPIRY });

  const refresh_token = this.jwtService.sign({
    sub: student.id,
    type: 'refresh',
    jti: NEW_JTI,
    deviceId: NEW_DEVICE_ID
  }, { expiresIn: this.REFRESH_TOKEN_EXPIRY });

  // 9. Refresh token ni redisga saqlash
  await this.redisService.set(
    `refresh:student:${student.id}:${NEW_JTI}`, 
    refresh_token, 
    60*60*24*7
  );

  console.log(`\n--- TOKENS GENERATED ---`);
  console.log(`Access token: ${access_token.substring(0, 50)}...`);
  console.log(`Refresh token: ${refresh_token.substring(0, 50)}...`);

  // 10. Response
  const response: LoginResponse = {
    access_token,
    refresh_token,
    device_id: NEW_DEVICE_ID,
    student: {
      id: student.id,
      first_name: student.first_name,
      last_name: student.last_name,
      email: student.email,
      phone_number: student.phone_number,
      age: student.age,
      photo: student.photo,
      isActive: student.isActive, 
      group_id: student.group_id,
      group: student.group ? {
        id: student.group.id,
        name: student.group.name,
        teacher_id: student.group.teacher_id,
        support_teacher_id: student.group.support_teacher_id,
        level_id: student.group.level_id,
        center_id: (student.group as any).center_id,
        mainTeacher: student.group.mainTeacher,
        supportTeacher: student.group.supportTeacher,
        level: student.group.level
      } : null,
      center_id: (student as any).center_id,
      center: (student as any).center ? {
        id: (student as any).center.id,
        name: (student as any).center.name,
        logo: (student as any).center.logo,
        location: (student as any).center.location,
        phone: (student as any).center.phone,
        is_active: (student as any).center.is_active,
      } : null,
    }
  };

  console.log(`\n========== LOGIN SUCCESS ==========`);
  console.log(`Returning device_id: ${response.device_id}\n`);

  return response;
}
  /**
   * REFRESH TOKEN
   */
  async refreshToken(dto: RefreshTokenDto): Promise<{ access_token: string }> {
    const { refresh_token } = dto;

    try {
      const payload = this.jwtService.verify(refresh_token);

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Noto\'g\'ri token turi');
      }

      const studentId = payload.sub;
      const jti = payload.jti;
      const deviceId = payload.deviceId;

      const session = await this.userDeviceModel.findOne({
        where: {
          user_type: 'student',
          user_id: studentId,
          jti: jti,
          device_id: deviceId,
          is_active: true,
        },
      });

      if (!session) {
        throw new UnauthorizedException('Sessiya bekor qilingan');
      }

      const redisKey = `refresh:student:${studentId}:${jti}`;
      const storedRefresh = await this.redisService.get(redisKey);

      if (!storedRefresh || storedRefresh !== refresh_token) {
        throw new UnauthorizedException('Refresh token yaroqsiz');
      }

      session.last_active = new Date();
      await session.save();

      const access_token = this.jwtService.sign({
        sub: studentId,
        type: 'student',
        jti: jti,
        deviceId: deviceId,
      }, { expiresIn: this.ACCESS_TOKEN_EXPIRY });

      return { access_token };
    } catch (e) {
      throw new UnauthorizedException('Refresh token yaroqsiz');
    }
  }

  /**
   * LOGOUT
   */
  async logout(studentId: number, jti: string, deviceId: string): Promise<{ message: string }> {
    const updated = await this.userDeviceModel.update(
      { is_active: false },
      {
        where: {
          user_type: 'student',
          user_id: studentId,
          jti: jti,
          device_id: deviceId,
          is_active: true,
        },
      }
    );

    if (updated[0] === 0) {
      throw new NotFoundException('Session topilmadi');
    }

    await this.redisService.del(`refresh:student:${studentId}:${jti}`);

    return { message: 'Muvaffaqiyatli chiqib ketildi' };
  }

  /**
   * LOGOUT ALL DEVICES
   */
  async logoutAllDevices(studentId: number): Promise<{ message: string }> {
    const sessions = await this.userDeviceModel.findAll({
      where: {
        user_type: 'student',
        user_id: studentId,
        is_active: true,
      },
    });

    for (const session of sessions) {
      await this.redisService.del(`refresh:student:${studentId}:${session.jti}`);
    }

    await this.userDeviceModel.update(
      { is_active: false },
      {
        where: {
          user_type: 'student',
          user_id: studentId,
          is_active: true,
        },
      }
    );

    return { message: 'Barcha qurilmalardan chiqib ketildi' };
  }

  /**
   * GET ACTIVE SESSIONS
   */
  async getActiveSessions(studentId: number) {
    const sessions = await this.userDeviceModel.findAll({
      where: {
        user_type: 'student',
        user_id: studentId,
        is_active: true,
      },
      order: [['last_active', 'DESC']],
    });

    return sessions.map(s => ({
      id: s.id,
      device_id: s.device_id,
      device_info: s.device_info,
      ip_address: s.ip_address,
      last_active: s.last_active,
      jti: s.jti,
    }));
  }

  /**
   * REMOVE SESSION
   */
  async removeSession(studentId: number, sessionId: number): Promise<{ message: string }> {
    const session = await this.userDeviceModel.findOne({
      where: {
        id: sessionId,
        user_type: 'student',
        user_id: studentId,
        is_active: true,
      },
    });

    if (!session) {
      throw new NotFoundException('Session topilmadi');
    }

    session.is_active = false;
    await session.save();

    await this.redisService.del(`refresh:student:${studentId}:${session.jti}`);

    return { message: 'Session o\'chirildi' };
  }

  async forgotPassword(forgotPasswordDto: ForgotPasswordDto) {
    const { email } = forgotPasswordDto;
    const student = await this.studentModel.findOne({ 
      where: { email },
      attributes: ['id', 'email', 'first_name']
    });
    
    if (!student) {
      throw new NotFoundException('Email topilmadi');
    }

    const resetCode = crypto.randomInt(100000, 999999).toString();
    await this.redisService.set(`reset_password:${email}`, resetCode, 600);

    return { 
      message: 'Kod emailga jo\'natildi',
      code: resetCode
    };
  }

  async resetPassword(resetPasswordDto: ResetPasswordDto) {
    const { email, code, new_password } = resetPasswordDto;
    const storedCode = await this.redisService.get(`reset_password:${email}`);

    if (!storedCode || storedCode !== code) {
      throw new BadRequestException('Kod noto\'g\'ri');
    }

    const student = await this.studentModel.findOne({ where: { email } });
    if (!student) {
      throw new NotFoundException('Student topilmadi');
    }

    await student.update({ password: new_password });
    await this.redisService.del(`reset_password:${email}`);
    await this.logoutAllDevices(student.id);

    return { message: 'Parol yangilandi' };
  }

  /**
   * The student's own profile photo. The file arrives in memory (no disk storage on the route), is
   * checked to be a real image, written under uploads/students and stored as its bare file name,
   * the way the admin's student form stores it.
   */
  async setPhoto(studentId: number, file: Express.Multer.File) {
    const student = await this.studentModel.findByPk(studentId);
    if (!student) {
      throw new NotFoundException('Student topilmadi');
    }
    if (!file?.buffer?.length) throw new BadRequestException('Rasm faylini tanlang');
    if (file.size > 8 * 1024 * 1024) throw new BadRequestException('Rasm 8 MB dan katta bo‘lmasin');
    const b = file.buffer;
    const ext =
      b[0] === 0xff && b[1] === 0xd8 ? '.jpg'
      : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? '.png'
      : b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP' ? '.webp'
      : b.slice(4, 12).toString('ascii').startsWith('ftyphei') || b.slice(4, 12).toString('ascii').startsWith('ftypmif') ? '.heic'
      : '';
    if (!ext) throw new BadRequestException('Faqat JPG, PNG, WEBP yoki HEIC rasm yuklang');
    const { mkdirSync, writeFileSync, unlinkSync, existsSync } = await import('fs');
    const { join } = await import('path');
    const dir = join(process.cwd(), 'uploads', 'students');
    mkdirSync(dir, { recursive: true });
    const fileName = `student-${studentId}-${Date.now()}${ext}`;
    writeFileSync(join(dir, fileName), b);
    const old = String(student.photo || '');
    await student.update({ photo: fileName });
    // The previous self-uploaded photo is no longer used.
    if (/^student-\d+-\d+\.(jpg|png|webp|heic)$/.test(old)) {
      const p = join(dir, old);
      try {
        if (existsSync(p)) unlinkSync(p);
      } catch {}
    }
    return { message: 'Rasm yuklandi', photo: fileName, photo_url: `uploads/students/${fileName}` };
  }

  /** The student removes their photo. */
  async removePhoto(studentId: number) {
    const student = await this.studentModel.findByPk(studentId);
    if (!student) throw new NotFoundException('Student topilmadi');
    const old = String(student.photo || '');
    await student.update({ photo: null } as any);
    // Only files the student uploaded themselves; admin-uploaded photos stay on disk.
    if (/^student-\d+-\d+\.(jpg|png|webp|heic)$/.test(old)) {
      const { existsSync, unlinkSync } = await import('fs');
      const { join } = await import('path');
      const p = join(process.cwd(), 'uploads', 'students', old);
      try {
        if (existsSync(p)) unlinkSync(p);
      } catch {}
    }
    return { message: 'Rasm o‘chirildi', photo: null };
  }

  async getProfile(studentId: number) {
    const student = await this.studentModel.findByPk(studentId, {
      include: [
        {
          model: GroupModel,
          include: [
            {
              model: TeacherModel,
              as: 'mainTeacher',
              attributes: { exclude: ['password'] }
            },
            {
              model: TeacherModel,
              as: 'supportTeacher',
              attributes: { exclude: ['password'] }
            },
            {
              model: LevelModel,
              as: 'level'
            }
          ]
        }
      ],
      attributes: { exclude: ['password'] },
    });

    if (!student) {
      throw new NotFoundException('Student topilmadi');
    }

    return student;
  }

  async verifyToken(token: string): Promise<any> {
    try {
      const payload = this.jwtService.verify(token);
      
      if (payload.type !== 'student') {
        throw new UnauthorizedException('Noto\'g\'ri token');
      }

      const session = await this.userDeviceModel.findOne({
        where: {
          user_type: 'student',
          user_id: payload.sub,
          jti: payload.jti,
          device_id: payload.deviceId,
          is_active: true,
        },
      });

      if (!session) {
        throw new UnauthorizedException('Session topilmadi');
      }

      return payload;
    } catch (e) {
      throw new UnauthorizedException('Token yaroqsiz');
    }
  }
}
