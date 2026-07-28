import { Table, Model, Column, DataType, ForeignKey, BelongsTo } from 'sequelize-typescript';
import { StudentModel } from './student.entity';
import { GroupModel } from '../../groups/model/group.entity';

@Table({ tableName: 'student_transfer_history', timestamps: false })
export class TransferHistoryModel extends Model<TransferHistoryModel> {
  @Column({ type: DataType.BIGINT, autoIncrement: true, primaryKey: true })
  id: number;

  @ForeignKey(() => StudentModel)
  @Column({ type: DataType.BIGINT, allowNull: false })
  student_id: number;

  @BelongsTo(() => StudentModel)
  student: StudentModel;

  @ForeignKey(() => GroupModel)
  @Column({ type: DataType.BIGINT, allowNull: true })
  from_group_id: number;

  @ForeignKey(() => GroupModel)
  @Column({ type: DataType.BIGINT, allowNull: false })
  to_group_id: number;

  @Column({ type: DataType.STRING, allowNull: true })
  from_group_name: string;

  @Column({ type: DataType.STRING, allowNull: false })
  to_group_name: string;

  @Column({ type: DataType.BIGINT, allowNull: true })
  transferred_by: number;

  @Column({ type: DataType.STRING, allowNull: true })
  transferred_by_name: string;

  @Column({ type: DataType.DATE, allowNull: false, defaultValue: DataType.NOW })
  transferred_at: Date;

  @Column({ type: DataType.BIGINT, allowNull: true })
  center_id: number;
}
