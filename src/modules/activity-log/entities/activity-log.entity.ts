import { Table, Column, Model, DataType } from 'sequelize-typescript';

@Table({ tableName: 'activity_logs', timestamps: false })
export class ActivityLogModel extends Model {
  @Column({ type: DataType.BIGINT, autoIncrement: true, primaryKey: true })
  id: number;

  @Column({ type: DataType.BIGINT, allowNull: false })
  user_id: number;

  @Column({ type: DataType.STRING(20), allowNull: false })
  user_type: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  user_name: string;

  @Column({ type: DataType.STRING(50), allowNull: false })
  action: string;

  @Column({ type: DataType.STRING(100), allowNull: true })
  entity_type: string;

  @Column({ type: DataType.STRING(50), allowNull: true })
  entity_id: string;

  @Column({ type: DataType.STRING(255), allowNull: true })
  entity_name: string;

  @Column({ type: DataType.JSONB, allowNull: true })
  details: any;

  @Column({ type: DataType.STRING(45), allowNull: true })
  ip_address: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  user_agent: string;

  @Column({ type: DataType.TEXT, allowNull: true })
  description: string;

  @Column({ type: DataType.BIGINT, allowNull: true })
  center_id: number;

  @Column({ type: DataType.DATE, allowNull: false, defaultValue: DataType.NOW })
  created_at: Date;
}
