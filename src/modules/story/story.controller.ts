import { Controller, Post, Body, Param, Get, Patch, Delete, Query, Req, UseInterceptors, UploadedFile, ForbiddenException, BadRequestException } from '@nestjs/common';
import { StoryService, type Viewer } from './story.service';
import { CreateStoryDto } from './dto/create-story.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { ApiConsumes, ApiBody, ApiTags, ApiOperation } from '@nestjs/swagger';

/** Images and videos, including iPhone HEIC/MOV; a phone sending a generic type is judged by extension. */
const mediaOk = (file: { mimetype?: string; originalname?: string }) =>
  /^(image\/(jpe?g|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|ogg|x-msvideo|3gpp|x-m4v))$/.test(file.mimetype) ||
  (/^(application\/octet-stream|)$/.test(file.mimetype || '') && /\.(jpe?g|png|webp|gif|heic|heif|mp4|mov|webm|m4v|3gp)$/i.test(file.originalname || ''));

const upload = FileInterceptor('file', {
  storage: diskStorage({
    destination: './uploads/stories',
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      cb(null, `${file.fieldname}-${uniqueSuffix}${extname(file.originalname).toLowerCase()}`);
    },
  }),
  fileFilter: (req, file, cb) => {
    if (!mediaOk(file)) {
      cb(new BadRequestException('Faqat rasm yoki video fayl qabul qilinadi!'), false);
    } else cb(null, true);
  },
  limits: { fileSize: 50 * 1024 * 1024 },
});

const viewer = (req: any): Viewer => ({ kind: String(req.user?.principal ?? req.user?.type ?? ''), id: Number(req.user?.sub ?? req.user?.id) });

/** Only the center's admins post stories; everyone in the center watches and likes them. */
function assertAdmin(req: any) {
  const kind = req.user?.principal;
  if (kind !== 'admin' && kind !== 'super_admin') throw new ForbiddenException('Storyni faqat o‘quv markaz administratori qo‘sha oladi');
}

@ApiTags('Stories')
@Controller('stories')
export class StoryController {
  constructor(private readonly storyService: StoryService) {}

  @Post()
  @ApiOperation({ summary: 'Yangi story yaratish (rasm/video va matn bilan)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        title: { type: 'string', example: 'Yangi Story' },
        description: { type: 'string', example: 'Story matni' },
      },
      required: ['file'],
    },
  })
  @UseInterceptors(upload)
  createStory(@Req() req: any, @UploadedFile() file: Express.Multer.File, @Body() dto: CreateStoryDto) {
    assertAdmin(req);
    if (!file && dto.instagram_url?.trim()) return this.storyService.createInstagram(dto, req.center_id);
    if (!file) throw new BadRequestException('Rasm, video yoki Instagram havolasi majburiy');
    return this.storyService.createStory({ ...dto, media_url: file.filename }, req.center_id);
  }

  @Patch(':id')
  @UseInterceptors(upload)
  update(@Req() req: any, @Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Body() dto: Partial<CreateStoryDto>) {
    assertAdmin(req);
    return this.storyService.updateStory(+id, dto, file?.filename);
  }

  @Delete(':id')
  delete(@Req() req: any, @Param('id') id: string) {
    assertAdmin(req);
    return this.storyService.deleteStory(+id);
  }

  @Post(':id/like')
  like(@Req() req: any, @Param('id') id: string) {
    return this.storyService.setLike(+id, viewer(req), true);
  }

  @Post(':id/unlike')
  unlike(@Req() req: any, @Param('id') id: string) {
    return this.storyService.setLike(+id, viewer(req), false);
  }

  /** The viewer is whoever is signed in; the old `/view/:viewerId` form ignores its id. */
  @Post([':id/view', ':id/view/:viewerId'])
  addView(@Req() req: any, @Param('id') id: string) {
    return this.storyService.addView(+id, viewer(req));
  }

  @Get()
  getAll(@Req() req: any, @Query('page') page?: string, @Query('limit') limit?: string, @Query('ig') ig?: string) {
    return this.storyService.getAllStories(viewer(req), page ? Number(page) : undefined, limit ? Number(limit) : undefined, req.center_id, ig === '1');
  }

  @Get(':id')
  getOne(@Req() req: any, @Param('id') id: string) {
    return this.storyService.getStory(+id, viewer(req));
  }
}
