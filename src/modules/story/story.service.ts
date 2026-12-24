import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { StoryModel } from './entities/story.entity';
import { StoryLikeModel } from './entities/story-like.entity';
import { StoryViewModel } from './entities/story-view.entity';
import { CreateStoryDto } from './dto/create-story.dto';
import { instagramPost } from '../../common/instagram';

export type Viewer = { kind: string; id: number };
const mediaType = (name?: string | null) => (name && /\.(mp4|mov|avi|webm|ogg|m4v|3gp)$/i.test(name) ? 'video' : 'image');

/**
 * A center's stories: a photo or video with a caption, posted by the center's admin.
 * Rows carry the center's id, so the tenant hooks keep every reader inside their own center.
 */
@Injectable()
export class StoryService implements OnModuleInit {
  private readonly logger = new Logger('StoryService');
  constructor(
    @InjectModel(StoryModel) private storyRepo: typeof StoryModel,
    @InjectModel(StoryLikeModel) private storyLikeRepo: typeof StoryLikeModel,
    @InjectModel(StoryViewModel) private storyViewRepo: typeof StoryViewModel,
  ) {}

  async onModuleInit() {
    const q = this.storyRepo.sequelize;
    if (!q) return;
    for (const sql of [
      `ALTER TABLE stories ADD COLUMN IF NOT EXISTS center_id INTEGER`,
      `ALTER TABLE stories ADD COLUMN IF NOT EXISTS instagram VARCHAR(64)`,
      `ALTER TABLE stories ALTER COLUMN title SET DEFAULT ''`,
      `CREATE INDEX IF NOT EXISTS stories_center_created ON stories (center_id, "createdAt" DESC)`,
      `ALTER TABLE story_views ADD COLUMN IF NOT EXISTS viewer_type VARCHAR(16)`,
      `CREATE INDEX IF NOT EXISTS story_views_story_viewer ON story_views (story_id, viewer_type, viewer_id)`,
    ]) {
      await q.query(sql).catch((e) => this.logger.warn(`Story schema: ${e.message}`));
    }
  }

  private likeWhere(storyId: number, v: Viewer) {
    return v.kind === 'teacher' ? { story_id: storyId, teacher_id: v.id } : { story_id: storyId, student_id: v.id };
  }

  private shape(s: StoryModel, v?: Viewer) {
    const views = s.views ?? [];
    const likes = s.likes ?? [];
    return {
      id: s.id,
      title: s.title,
      description: s.description,
      media_url: s.media_url,
      media_type: mediaType(s.media_url),
      instagram: s.instagram ?? null,
      likes: likes.length,
      views: views.length,
      created_at: (s as any).createdAt,
      updated_at: (s as any).updatedAt,
      ...(v && v.kind !== 'admin' && v.kind !== 'super_admin'
        ? {
            seen: views.some((x) => Number(x.viewer_id) === v.id && (x.viewer_type ?? 'student') === v.kind),
            liked: likes.some((x) => (v.kind === 'teacher' ? Number(x.teacher_id) === v.id : v.kind === 'student' && Number(x.student_id) === v.id)),
          }
        : {}),
    };
  }

  async createStory(dto: CreateStoryDto & { media_url: string }, centerId?: number) {
    const row = await this.storyRepo.create({
      title: (dto.title ?? '').trim(),
      description: dto.description ?? null,
      media_url: dto.media_url,
      center_id: centerId ?? null,
    } as any);
    return this.shape(row);
  }

  /** A post or reel by its link; the picture stays on Instagram. */
  async createInstagram(dto: CreateStoryDto, centerId?: number) {
    const post = instagramPost(dto.instagram_url);
    if (!post) throw new BadRequestException('Bu Instagram post havolasi emas. Postda «Havolani nusxalash»ni bosib, shu yerga qo‘ying');
    // The same post may be linked as /p/ and as /reel/.
    const code = post.split('/')[1];
    if (await this.storyRepo.findOne({ where: { instagram: [`p/${code}`, `reel/${code}`] } })) throw new BadRequestException('Bu post allaqachon qo‘shilgan');
    const row = await this.storyRepo.create({ title: (dto.title ?? '').trim(), description: dto.description ?? null, media_url: '', instagram: post, center_id: centerId ?? null } as any);
    return this.shape(row);
  }

  async updateStory(storyId: number, dto: Partial<CreateStoryDto>, fileName?: string) {
    const story = await this.storyRepo.findByPk(storyId);
    if (!story) throw new NotFoundException('Story topilmadi');
    const data: any = {};
    if (dto.title !== undefined) data.title = String(dto.title).trim();
    if (dto.description !== undefined) data.description = dto.description;
    if (fileName && !story.instagram) data.media_url = fileName;
    await story.update(data);
    return this.getStory(storyId);
  }

  async deleteStory(storyId: number) {
    const story = await this.storyRepo.findByPk(storyId);
    if (!story) throw new NotFoundException('Story topilmadi');
    await story.destroy();
    return { message: 'Story o‘chirildi', story_id: storyId };
  }

  /** Likes are for students and teachers (the table has no column for parents). */
  async setLike(storyId: number, v: Viewer, on: boolean) {
    const story = await this.storyRepo.findByPk(storyId);
    if (!story) throw new NotFoundException('Story topilmadi');
    if (v.kind === 'student' || v.kind === 'teacher') {
      const where = this.likeWhere(storyId, v);
      if (on) await this.storyLikeRepo.findOrCreate({ where, defaults: where as any });
      else await this.storyLikeRepo.destroy({ where });
    }
    const likes = await this.storyLikeRepo.count({ where: { story_id: storyId } });
    return { story_id: storyId, liked: on, likes };
  }

  async addView(storyId: number, v: Viewer) {
    const story = await this.storyRepo.findByPk(storyId);
    if (!story) throw new NotFoundException('Story topilmadi');
    if (v.kind === 'student' || v.kind === 'teacher' || v.kind === 'parent') {
      await this.storyViewRepo.findOrCreate({
        where: { story_id: storyId, viewer_id: v.id, viewer_type: v.kind },
        defaults: { story_id: storyId, viewer_id: v.id, viewer_type: v.kind } as any,
      });
    }
    const views = await this.storyViewRepo.count({ where: { story_id: storyId } });
    return { story_id: storyId, views };
  }

  /** Newest first. With `page` (admin panel) a paginated envelope; without it a plain list (apps). */
  async getAllStories(v?: Viewer, page?: number, limit?: number, centerId?: number, instagram = false) {
    const rows = await this.storyRepo.findAll({
      // An app from before Instagram stories would show them as a broken picture, so it is not sent them.
      where: page || instagram ? {} : { instagram: null },
      include: [StoryLikeModel, StoryViewModel],
      order: [['createdAt', 'DESC']],
    });
    // The apps draw the story ring with the center's own name and logo.
    const center = centerId ? await this.center(centerId) : null;
    const list = rows.map((s) => ({ ...this.shape(s, v), center_name: center?.name ?? null, center_logo: center?.logo ? `uploads/centers/${center.logo}` : null }));
    if (!page) return list;
    const l = Math.min(Math.max(Number(limit) || 10, 1), 100);
    const p = Math.max(Number(page) || 1, 1);
    return { data: list.slice((p - 1) * l, p * l), total: list.length, page: p, limit: l, totalPages: Math.max(1, Math.ceil(list.length / l)) };
  }

  private async center(id: number): Promise<{ name: string; logo: string | null } | null> {
    const rows: any[] = await this.storyRepo.sequelize!.query('SELECT name, logo FROM education_centers WHERE id = :id LIMIT 1', {
      replacements: { id },
      type: 'SELECT' as any,
    });
    return rows[0] ?? null;
  }

  async getStory(storyId: number, v?: Viewer) {
    const story = await this.storyRepo.findByPk(storyId, { include: [StoryLikeModel, StoryViewModel] });
    if (!story) throw new NotFoundException('Story topilmadi');
    return this.shape(story, v);
  }
}
