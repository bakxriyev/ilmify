import {
  Table,
  Model,
  Column,
  DataType,
  ForeignKey,
  BelongsTo,
  HasMany,
  CreatedAt,
  UpdatedAt,
} from "sequelize-typescript";
import { GroupModel } from "../../groups/model/group.entity";
import { ChatMessageModel } from "./chat-message.entity";

export enum ChatRoomType {
  STUDENT = "student",
  PARENT = "parent",
  /** One-to-one: a student and a teacher (usually the group's support teacher). */
  DIRECT = "direct",
}

@Table({
  tableName: "chat_rooms",
  timestamps: true,
  createdAt: "created_at",
  updatedAt: "updated_at",
  // Uniqueness is two partial indexes (see ChatService.onModuleInit):
  // one group room per (group_id, type), one direct room per (teacher_id, student_id).
})
export class ChatRoomModel extends Model {
  @Column({ type: DataType.BIGINT, autoIncrement: true, primaryKey: true })
  id: number;

  @ForeignKey(() => GroupModel)
  @Column({ type: DataType.BIGINT, allowNull: false })
  group_id: number;

  @Column({
    type: DataType.ENUM(...Object.values(ChatRoomType)),
    allowNull: false,
    defaultValue: ChatRoomType.STUDENT,
  })
  type: ChatRoomType;

  /** Group photo set by a teacher; the center's logo is shown when empty. */
  @Column({ type: DataType.STRING, allowNull: true })
  photo: string;

  @Column({ type: DataType.BIGINT, allowNull: true })
  pinned_message_id: number;

  /** Direct rooms only. */
  @Column({ type: DataType.BIGINT, allowNull: true })
  student_id: number;

  /** Direct rooms only. */
  @Column({ type: DataType.BIGINT, allowNull: true })
  teacher_id: number;

  @BelongsTo(() => GroupModel, { foreignKey: "group_id", as: "group" })
  group: GroupModel;

  @HasMany(() => ChatMessageModel, { foreignKey: "room_id", as: "messages" })
  messages: ChatMessageModel[];

  @CreatedAt
  @Column({ type: DataType.DATE })
  created_at: Date;

  @UpdatedAt
  @Column({ type: DataType.DATE })
  updated_at: Date;
}
