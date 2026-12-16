import { Controller, Post, Body, Patch, Delete, Get, Param, Query, Req, UseInterceptors, UploadedFile, ForbiddenException, BadRequestException } from '@nestjs/common';
import { NewsService } from './news.service';
import { CreateNewsDto } from './dto/create-news.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { ApiConsumes, ApiBody, ApiTags } from '@nestjs/swagger';

/** Images and videos, including iPhone HEIC/MOV; a phone sending a generic type is judged by extension. */
const mediaOk = (file: { mimetype?: string; originalname?: string }) =>
  /^(image\/(jpe?g|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|ogg|x-msvideo|3gpp|x-m4v))$/.test(file.mimetype) ||
  (/^(application\/octet-stream|)$/.test(file.mimetype || '') && /\.(jpe?g|png|webp|gif|heic|heif|mp4|mov|webm|m4v|3gp)$/i.test(file.originalname || ''));

const upload = FileInterceptor('file', {
  storage: diskStorage({
    destination: './uploads/news',
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      cb(null, `${file.fieldname}-${uniqueSuffix}${extname(file.originalname).toLowerCase()}`);
    },
  }),
  fileFilter: (req, file, cb) => {
    if (!mediaOk(file)) {
      cb(new BadRequestException('Faqat rasm yoki video yuklash mumkin'), false);
    } else cb(null, true);
  },
  limits: { fileSize: 50 * 1024 * 1024 },
});

/** Only the center's admins publish; students, parents and teachers read their own center's news. */
function assertAdmin(req: any) {
  const kind = req.user?.principal;
  if (kind !== 'admin' && kind !== 'super_admin') throw new ForbiddenException('Yangilikni faqat o‘quv markaz administratori qo‘sha oladi');
}

@ApiTags('News')
@Controller('news')
export class NewsController {
  constructor(private readonly newsService: NewsService) {}

  @Post(['', 'upload'])
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        title: { type: 'string' },
        description: { type: 'string' },
        news_date: { type: 'string', format: 'date' },
      },
    },
  })
  @UseInterceptors(upload)
  async uploadNews(@Req() req: any, @UploadedFile() file: Express.Multer.File, @Body() dto: CreateNewsDto) {
    assertAdmin(req);
    return this.newsService.createNews(dto, file?.filename, req.center_id);
  }

  @Patch(':id')
  @UseInterceptors(upload)
  async updateNews(@Req() req: any, @Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Body() dto: Partial<CreateNewsDto>) {
    assertAdmin(req);
    return this.newsService.updateNews(+id, dto, file?.filename);
  }

  @Delete(':id')
  async deleteNews(@Req() req: any, @Param('id') id: string) {
    assertAdmin(req);
    return this.newsService.deleteNews(+id);
  }

  @Get()
  async getAll(@Query('page') page?: string, @Query('limit') limit?: string) {
    return this.newsService.getAllNews(page ? Number(page) : undefined, limit ? Number(limit) : undefined);
  }

  @Get(':id')
  async getOne(@Param('id') id: string) {
    return this.newsService.getNews(+id);
  }
}
