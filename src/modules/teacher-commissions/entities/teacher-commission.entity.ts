import { Table, Column, Model, DataType, ForeignKey, BelongsTo, CreatedAt, UpdatedAt } from 'sequelize-typescript';
import { TeacherModel } from '../../teachers';
import { EducationCenterModel } from '../../education-centers/entities/education-center.entity';

@Table({ tableName: 'teacher_commissions', timestamps: true })
export class TeacherCommissionModel extends Model {
  @Column({ type: DataType.BIGINT, autoIncrement: true, primaryKey: true })
  id: number;

  @ForeignKey(() => TeacherModel)
  @Column({ type: DataType.BIGINT, allowNull: false, unique: true })
  teacher_id: number;

  @BelongsTo(() => TeacherModel)
  teacher: TeacherModel;

  @Column({ type: DataType.DECIMAL(5, 2), allowNull: false, defaultValue: 0 })
  percentage: number;

  @ForeignKey(() => EducationCenterModel)
  @Column({ type: DataType.BIGINT, allowNull: true })
  center_id: number;

  @BelongsTo(() => EducationCenterModel)
  center: EducationCenterModel;

  @CreatedAt
  created_at: Date;

  @UpdatedAt
  updated_at: Date;
}
