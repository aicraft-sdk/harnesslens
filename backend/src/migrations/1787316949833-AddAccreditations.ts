import { MigrationInterface, QueryRunner } from "typeorm";

export class AddAccreditations1787316949833 implements MigrationInterface {
    name = 'AddAccreditations1787316949833'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "accreditations" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "submission_id" uuid NOT NULL, "accreditor_id" uuid NOT NULL, "profile_id" character varying NOT NULL, "profile_version" character varying NOT NULL, "verdict" character varying NOT NULL, "breakdown" jsonb NOT NULL, "issued_at" TIMESTAMP WITH TIME ZONE NOT NULL, "signature" character varying NOT NULL, "key_id" character varying NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_5b9449ae061c7c1bd458f4567a0" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "accreditations" ADD CONSTRAINT "FK_7ae7cf5833cc59c4cb6898395c1" FOREIGN KEY ("submission_id") REFERENCES "submissions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "accreditations" ADD CONSTRAINT "FK_eb807686f90f5dc7c96629a9c5b" FOREIGN KEY ("accreditor_id") REFERENCES "accreditors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "accreditations" DROP CONSTRAINT "FK_eb807686f90f5dc7c96629a9c5b"`);
        await queryRunner.query(`ALTER TABLE "accreditations" DROP CONSTRAINT "FK_7ae7cf5833cc59c4cb6898395c1"`);
        await queryRunner.query(`DROP TABLE "accreditations"`);
    }

}
