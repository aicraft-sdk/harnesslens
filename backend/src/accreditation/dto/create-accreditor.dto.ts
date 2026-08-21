import 'reflect-metadata';
import { IsString } from 'class-validator';

export class CreateAccreditorDto {
  @IsString() name!: string;
}
