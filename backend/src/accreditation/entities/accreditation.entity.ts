import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Submission } from '../../submissions/entities/submission.entity';
import { Accreditor } from './accreditor.entity';

// Insert-only, append-only (Durable Decision 6): no update/delete repository method is ever
// exposed for this entity. Multiple accreditors (or the same one, re-run) may issue separate
// records against the same submission -- there is no upsert/single-record-per-submission
// constraint.
@Entity({ name: 'accreditations' })
export class Accreditation {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'submission_id', type: 'uuid' })
  submissionId!: string;

  @ManyToOne(() => Submission)
  @JoinColumn({ name: 'submission_id' })
  submission?: Submission;

  @Column({ name: 'accreditor_id', type: 'uuid' })
  accreditorId!: string;

  @ManyToOne(() => Accreditor)
  @JoinColumn({ name: 'accreditor_id' })
  accreditor?: Accreditor;

  @Column({ name: 'profile_id', type: 'varchar' })
  profileId!: string;

  @Column({ name: 'profile_version', type: 'varchar' })
  profileVersion!: string;

  @Column({ type: 'varchar' })
  verdict!: 'pass' | 'fail';

  @Column({ type: 'jsonb' })
  breakdown!: unknown;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  @Column({ type: 'varchar' })
  signature!: string;

  @Column({ name: 'key_id', type: 'varchar' })
  keyId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
