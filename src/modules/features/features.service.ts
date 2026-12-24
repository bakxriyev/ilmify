import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize';
import { instagramName } from '../../common/instagram';
import { SqlService } from '../../common/sql-service';
import { SupportBookingService } from '../support-booking/support-booking.service';

export type HomeworkMode = 'off' | 'simple' | 'units';

/** What a center has switched on. Set by the super admin, read by every app. */
export interface CenterFeatures {
  coins: boolean;
  online_payments: boolean;
  cd_mock: boolean;
  /** English-language center: the student's web and app interface is in English. */
  english_ui: boolean;
  /** Speaking rooms: the super admin opens the module for a center, */
  speaking: boolean;
  /** and the center's own admin may switch it off and on again. Students get it when both are on. */
  speaking_on: boolean;
  homework_mode: HomeworkMode;
  /** Coins a student earns for a unit's homework done at 100%. */
  unit_coins: number;
  /** A unit's homework opens only when the previous one reached this percent. */
  unlock_percent: number;
  /** The center's public Instagram name: its latest posts open from the stories row. */
  instagram: string | null;
}

export const FEATURE_DEFAULTS: CenterFeatures = {
  coins: false,
  // Online payments shipped before this switch existed: centers that set them up keep them.
  online_payments: true,
  cd_mock: false,
  english_ui: false,
  speaking: false,
  speaking_on: true,
  homework_mode: 'off',
  unit_coins: 100,
  unlock_percent: 80,
  instagram: null,
};

const MODES: HomeworkMode[] = ['off', 'simple', 'units'];

@Injectable()
export class FeaturesService extends SqlService {
  private cache = new Map<number, { at: number; v: CenterFeatures }>();

  constructor(@InjectConnection() db: Sequelize, private readonly refs: ModuleRef) {
    super(db);
  }

  /** What the apps read: the switches and the center's branches, so a group can show where it meets. */
  async mine(req: any) {
    const { centerId } = this.who(req);
    const [f, survey, referral, booking, branches] = await Promise.all([
      this.get(centerId),
      // The center's own admin switches this one (TeacherSurveyService).
      this.one(`SELECT enabled FROM teacher_survey_settings WHERE center_id = :c`, { c: centerId }).catch(() => undefined),
      this.one(`SELECT enabled FROM referral_settings WHERE center_id = :c`, { c: centerId }).catch(() => undefined),
      // Only for those who have the section: every student, and teachers with hours of their own.
      this.refs.get(SupportBookingService, { strict: false }).availableTo(req),
      this.q(`SELECT id, name FROM center_branches WHERE center_id = :c ORDER BY is_main DESC, sort_order, id`, { c: centerId }),
    ]);
    return { ...f, teacher_survey: !!survey?.enabled, referral: !!referral?.enabled, support_booking: booking, branches };
  }

  static merge(raw: any): CenterFeatures {
    const f = { ...(raw && typeof raw === 'object' ? raw : {}) };
    return {
      coins: f.coins === undefined ? FEATURE_DEFAULTS.coins : !!f.coins,
      online_payments: f.online_payments === undefined ? FEATURE_DEFAULTS.online_payments : !!f.online_payments,
      cd_mock: f.cd_mock === undefined ? FEATURE_DEFAULTS.cd_mock : !!f.cd_mock,
      english_ui: f.english_ui === undefined ? FEATURE_DEFAULTS.english_ui : !!f.english_ui,
      speaking: f.speaking === undefined ? FEATURE_DEFAULTS.speaking : !!f.speaking,
      speaking_on: f.speaking_on === undefined ? FEATURE_DEFAULTS.speaking_on : !!f.speaking_on,
      homework_mode: MODES.includes(f.homework_mode) ? f.homework_mode : FEATURE_DEFAULTS.homework_mode,
      unit_coins: Number.isFinite(Number(f.unit_coins)) && Number(f.unit_coins) >= 0 ? Math.min(100000, Math.round(Number(f.unit_coins))) : FEATURE_DEFAULTS.unit_coins,
      unlock_percent: Number.isFinite(Number(f.unlock_percent)) ? Math.max(0, Math.min(100, Math.round(Number(f.unlock_percent)))) : FEATURE_DEFAULTS.unlock_percent,
      instagram: instagramName(f.instagram),
    };
  }

  /** Only the known keys, validated; unknown keys (e.g. "demo") are kept as they are in the row. */
  static clean(patch: any): Partial<CenterFeatures> {
    const out: Partial<CenterFeatures> = {};
    if (!patch || typeof patch !== 'object') return out;
    for (const k of ['coins', 'online_payments', 'cd_mock', 'english_ui', 'speaking', 'speaking_on'] as const) if (k in patch) out[k] = !!patch[k];
    if ('homework_mode' in patch) {
      if (!MODES.includes(patch.homework_mode)) throw new BadRequestException('Uy ishi rejimi noto‘g‘ri');
      out.homework_mode = patch.homework_mode;
    }
    if ('unit_coins' in patch) {
      const n = Number(patch.unit_coins);
      if (!Number.isInteger(n) || n < 0 || n > 100000) throw new BadRequestException('Unit uchun coin 0 dan 100 000 gacha bo‘lishi kerak');
      out.unit_coins = n;
    }
    if ('unlock_percent' in patch) {
      const n = Number(patch.unlock_percent);
      if (!Number.isInteger(n) || n < 0 || n > 100) throw new BadRequestException('Ochilish foizi 0 dan 100 gacha bo‘lishi kerak');
      out.unlock_percent = n;
    }
    return out;
  }

  async get(centerId: number): Promise<CenterFeatures> {
    if (!centerId) return { ...FEATURE_DEFAULTS };
    const hit = this.cache.get(centerId);
    if (hit && Date.now() - hit.at < 15_000) return hit.v;
    const row = await this.one(`SELECT features FROM education_centers WHERE id = :c`, { c: centerId });
    const v = FeaturesService.merge(row?.features);
    this.cache.set(centerId, { at: Date.now(), v });
    return v;
  }

  async set(centerId: number, patch: any): Promise<CenterFeatures> {
    return this.write(centerId, FeaturesService.clean(patch));
  }

  /** The center's admin sets its own Instagram name; an empty one takes it off. */
  async setInstagram(centerId: number, input: unknown): Promise<{ instagram: string | null }> {
    const text = String(input ?? '').trim();
    const name = text ? instagramName(text) : null;
    if (text && !name) throw new BadRequestException('Instagram nomini to‘g‘ri kiriting. Masalan: @ilmify.edu');
    return { instagram: (await this.write(centerId, { instagram: name })).instagram };
  }

  private async write(centerId: number, clean: Partial<CenterFeatures>): Promise<CenterFeatures> {
    const row = await this.one(
      `UPDATE education_centers
          SET features = (COALESCE(features::jsonb, '{}'::jsonb) || CAST(:p AS JSONB))::json, updated_at = NOW()
        WHERE id = :c RETURNING features`,
      { c: centerId, p: JSON.stringify(clean) },
    );
    if (!row) throw new NotFoundException('Markaz topilmadi');
    this.cache.delete(centerId);
    return FeaturesService.merge(row.features);
  }

  /** Admin of a center may tune these two numbers; the switches stay with the super admin. */
  async setTuning(centerId: number, patch: any): Promise<CenterFeatures> {
    const allowed: any = {};
    for (const k of ['unit_coins', 'unlock_percent']) if (patch && k in patch) allowed[k] = patch[k];
    return this.set(centerId, allowed);
  }
}
