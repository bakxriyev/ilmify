import {
  Table,
  Column,
  Model,
  DataType,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { GroupModel } from '../../groups/model/group.entity';
import { UnitModel } from '../../units/model';
import { RoomModel } from '../../rooms/entities/room.entity';

@Table({ tableName: 'group_lessons', timestamps: false, indexes: [
  { fields: ['group_id', 'date'] },
  { fields: ['group_id'] },
] })
export class GroupLessonModel extends Model<GroupLessonModel> {
  @Column({ type: DataType.BIGINT, autoIncrement: true, primaryKey: true })
  id: number;

  @ForeignKey(() => GroupModel)
  @Column({ type: DataType.BIGINT, allowNull: false })
  group_id: number;

  @ForeignKey(() => UnitModel)
  @Column({ type: DataType.BIGINT, allowNull: true })
  unit_id: number;

  @ForeignKey(() => RoomModel)
  @Column({ type: DataType.BIGINT, allowNull: true })
  room_id: number;

  @Column({ type: DataType.DATE, allowNull: false })
  date: Date;

  @Column({ type: DataType.TIME, allowNull: false })
  time: string;

  @Column({ type: DataType.TIME, allowNull: true })
  start_time: string;

  @Column({ type: DataType.TIME, allowNull: true })
  end_time: string;

  @Column({ type: DataType.ENUM('odd', 'even', 'everyday'), allowNull: false })
  parity: 'odd' | 'even' | 'everyday';

  @Column({ type: DataType.STRING, allowNull: true })
  weekdays: string;

  /** lesson, holiday (no class, not billed), exam or revision. */
  @Column({ type: DataType.STRING(12), allowNull: false, defaultValue: 'lesson' })
  day_type: 'lesson' | 'holiday' | 'exam' | 'revision';

  /** The homework unit taught that day (homework mode "units"). */
  @Column({ type: DataType.INTEGER, allowNull: true })
  lms_unit_id: number | null;

  @Column({ type: DataType.STRING(200), allowNull: true })
  day_note: string | null;

  @BelongsTo(() => GroupModel, 'group_id')
  group: GroupModel;

  @BelongsTo(() => UnitModel, 'unit_id')
  unit: UnitModel;

  @BelongsTo(() => RoomModel, 'room_id')
  room: RoomModel;
}