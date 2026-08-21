import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Accreditor } from './accreditor.entity';

@Entity({ name: 'accreditor_signing_keys' })
export class AccreditorSigningKey {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: string;

  @Column({ name: 'accreditor_id', type: 'uuid' })
  accreditorId!: string;

  @ManyToOne(() => Accreditor)
  @JoinColumn({ name: 'accreditor_id' })
  accreditor?: Accreditor;

  @Column({ name: 'public_key', type: 'varchar' })
  publicKey!: string;

  @Column({ name: 'key_id', type: 'varchar', unique: true })
  keyId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
}
