import 'reflect-metadata';
import { IsIn, IsISO8601, IsObject, IsString, IsUUID } from 'class-validator';

// `submissionId` deliberately is NOT a field here -- it comes from the trusted `:id` route param
// (`POST /submissions/:id/accreditations`), never from client-controlled body input, mirroring
// this repo's discipline of never trusting a client-supplied identifier for something the server
// itself resolves and binds into the canonical payload it verifies against.
export class CreateAccreditationDto {
  @IsUUID() accreditorId!: string;
  @IsString() keyId!: string;
  @IsString() profileId!: string;
  @IsString() profileVersion!: string;
  @IsIn(['pass', 'fail']) verdict!: 'pass' | 'fail';
  @IsObject() breakdown!: Record<string, unknown>;
  @IsISO8601() issuedAt!: string;
  @IsString() signature!: string;
}
