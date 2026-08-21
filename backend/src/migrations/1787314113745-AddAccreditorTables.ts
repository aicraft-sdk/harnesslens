import { MigrationInterface, QueryRunner } from "typeorm";

export class AddAccreditorTables1787314113745 implements MigrationInterface {
    name = 'AddAccreditorTables1787314113745'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "accreditors" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying NOT NULL, "api_key_hash" character varying NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_3114c1b7224d1174475abd3715c" UNIQUE ("name"), CONSTRAINT "UQ_547f05b69ad7106ea8a1801d34c" UNIQUE ("api_key_hash"), CONSTRAINT "PK_db5d514f1f3dbbd718f2f8feaf0" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "accreditor_signing_keys" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "accreditor_id" uuid NOT NULL, "public_key" character varying NOT NULL, "key_id" character varying NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "revoked_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "UQ_d20ef934994c1d6e24c9728f15c" UNIQUE ("key_id"), CONSTRAINT "PK_69ef10e2af81f9b35d0a2a34ef2" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "accreditor_signing_keys" ADD CONSTRAINT "FK_ab7e8f8516ff72800fc3eb6aded" FOREIGN KEY ("accreditor_id") REFERENCES "accreditors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "accreditor_signing_keys" DROP CONSTRAINT "FK_ab7e8f8516ff72800fc3eb6aded"`);
        await queryRunner.query(`DROP TABLE "accreditor_signing_keys"`);
        await queryRunner.query(`DROP TABLE "accreditors"`);
    }

}
