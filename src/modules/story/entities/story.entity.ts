// src/modules/story/entities/story.entity.ts
import { Table, Column, Model, DataType, HasMany } from 'sequelize-typescript';
import { StoryViewModel } from './story-view.entity';
import { StoryLikeModel } from './story-like.entity';

@Table({ tableName: 'stories', timestamps: true })
export class StoryModel extends Model {
  @Column({ type: DataType.STRING, allowNull: false, defaultValue: '' })
  title: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  description: string;

  @Column({ type: DataType.STRING, allowNull: false })
  media_url: string; // video yoki photo fayl

  /** `p/CODE` or `reel/CODE`: the story is an Instagram post shown in Instagram's own frame, without a file here. */
  @Column({ type: DataType.STRING(64), allowNull: true })
  instagram?: string | null;

  /** The center that posted it. Set from the admin's account; readers only ever see their own center's stories. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  center_id?: number;

  // Views
  @HasMany(() => StoryViewModel, 'story_id')
  views: StoryViewModel[];

  // Likes
  @HasMany(() => StoryLikeModel, 'story_id')
  likes: StoryLikeModel[];
}
