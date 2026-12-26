import { IsBoolean } from 'class-validator';

export class SetRemindersDto {
  @IsBoolean()
  enabled: boolean;
}
