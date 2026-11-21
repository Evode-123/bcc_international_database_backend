import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToMany,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { Role } from './Role';
import { Disciple } from './Disciple';
import { Site } from './Site';
import { Country } from './Country';
import { Continent } from './Continent';

@Entity('admin_users')
export class AdminUser {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'full_name', type: 'varchar', length: 150, nullable: true })
  fullName?: string;

  @Column({ type: 'varchar', length: 150, unique: true })
  @Index()
  email!: string;

  @Column({ name: 'phone_number', type: 'varchar', length: 30, nullable: true })
  phoneNumber?: string;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash!: string;

  @Column({ name: 'role_id' })
  @Index()
  roleId!: number;

  @ManyToOne(() => Role, (role) => role.adminUsers)
  @JoinColumn({ name: 'role_id' })
  role!: Role;

  // ---- Where this user works (see utils/roleScope.util.ts) ----
  // Exactly ONE of these is set, matching the role:
  //   site_coordinator   -> siteId
  //   country_overseer   -> countryId
  //   continent_overseer -> continentId
  // Always NULL for admin / super_admin, who see everything.
  @Column({ name: 'site_id', nullable: true })
  @Index()
  siteId?: number | null;

  @ManyToOne(() => Site, { nullable: true })
  @JoinColumn({ name: 'site_id' })
  site?: Site | null;

  @Column({ name: 'country_id', nullable: true })
  @Index()
  countryId?: number | null;

  @ManyToOne(() => Country, { nullable: true })
  @JoinColumn({ name: 'country_id' })
  country?: Country | null;

  @Column({ name: 'continent_id', nullable: true })
  @Index()
  continentId?: number | null;

  @ManyToOne(() => Continent, { nullable: true })
  @JoinColumn({ name: 'continent_id' })
  continent?: Continent | null;

  @Column({ name: 'must_change_password', type: 'boolean', default: true })
  mustChangePassword!: boolean;

  @Column({ name: 'profile_completed', type: 'boolean', default: false })
  profileCompleted!: boolean;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  // Self-referencing: every admin user is created by another admin user,
  // except the auto-seeded first super_admin, where this stays NULL.
  @Column({ name: 'created_by', nullable: true })
  createdById?: number | null;

  @ManyToOne(() => AdminUser, (adminUser) => adminUser.createdUsers, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'created_by' })
  createdBy?: AdminUser | null;

  @OneToMany(() => AdminUser, (adminUser) => adminUser.createdBy)
  createdUsers!: AdminUser[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @OneToMany(() => Disciple, (disciple) => disciple.createdBy)
  createdDisciples!: Disciple[];

  @OneToMany(() => Disciple, (disciple) => disciple.updatedBy)
  updatedDisciples!: Disciple[];
}