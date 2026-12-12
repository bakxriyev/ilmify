import { Injectable, Logger, NotFoundException, OnModuleInit, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { NewsModel } from './entities/news.entity';
import { CreateNewsDto } from './dto/create-news.dto';

const mediaType = (name?: string | null) => (!name ? null : /\.(mp4|mov|avi|webm|ogg)$/i.test(name) ? 'video' : 'image');

/**
 * A center's news. Every row carries the publishing center's id; the tenant hooks
 * (TenantScopeService) pin reads and writes to the caller's center.
 */
@Injectable()
export class NewsService implements OnModuleInit {
  private readonly logger = new Logger('NewsService');
  constructor(@InjectModel(NewsModel) private newsRepo: typeof NewsModel) {}

  // Production has no sync: add what this version needs, idempotently.
  async onModuleInit() {
    const q = this.newsRepo.sequelize;
    if (!q) return;
    for (const sql of [
      `ALTER TABLE news ADD COLUMN IF NOT EXISTS center_id INTEGER`,
      `CREATE INDEX IF NOT EXISTS news_center_created ON news (center_id, "createdAt" DESC)`,
    ]) {
      await q.query(sql).catch((e) => this.logger.warn(`News schema: ${e.message}`));
    }
  }

  private shape(n: NewsModel) {
    const j = n.get({ plain: true }) as any;
    // `content` and `image` (path under /uploads) are what the admin panel reads.
    return { ...j, content: j.description, image: j.media_url ? `news/${j.media_url}` : null, created_at: j.createdAt, updated_at: j.updatedAt, media_type: mediaType(j.media_url) };
  }

  private body(dto: Partial<CreateNewsDto>) {
    const out: any = {};
    if (dto.title !== undefined) out.title = String(dto.title).trim();
    const text = dto.description ?? dto.content;
    if (text !== undefined) out.description = text;
    if (dto.news_date) out.news_date = dto.news_date;
    return out;
  }

  async createNews(dto: CreateNewsDto, fileName?: string, centerId?: number) {
    const data = this.body(dto);
    if (!data.title) throw new BadRequestException('Sarlavha majburiy');
    const row = await this.newsRepo.create({ ...data, media_url: fileName ?? null, center_id: centerId ?? null });
    return this.shape(row);
  }

  async updateNews(id: number, dto: Partial<CreateNewsDto>, fileName?: string) {
    const news = await this.newsRepo.findByPk(id);
    if (!news) throw new NotFoundException('Yangilik topilmadi');
    const data = this.body(dto);
    if (data.title === '') throw new BadRequestException('Sarlavha bo‘sh bo‘lmasin');
    if (fileName) data.media_url = fileName;
    await news.update(data);
    return this.shape(news);
  }

  async deleteNews(id: number) {
    const news = await this.newsRepo.findByPk(id);
    if (!news) throw new NotFoundException('Yangilik topilmadi');
    await news.destroy();
    return { message: 'Yangilik o‘chirildi', news_id: id };
  }

  /** Newest first. With `page` (admin panel) a paginated envelope; without it a plain list (apps). */
  async getAllNews(page?: number, limit?: number) {
    if (!page) {
      const rows = await this.newsRepo.findAll({ order: [['createdAt', 'DESC']], limit: 100 });
      return rows.map((r) => this.shape(r));
    }
    const l = Math.min(Math.max(Number(limit) || 10, 1), 100);
    const p = Math.max(Number(page) || 1, 1);
    const { rows, count } = await this.newsRepo.findAndCountAll({ order: [['createdAt', 'DESC']], limit: l, offset: (p - 1) * l });
    return { data: rows.map((r) => this.shape(r)), total: count, page: p, limit: l, totalPages: Math.max(1, Math.ceil(count / l)) };
  }

  async getNews(id: number) {
    const news = await this.newsRepo.findByPk(id);
    if (!news) throw new NotFoundException('Yangilik topilmadi');
    return this.shape(news);
  }
}
