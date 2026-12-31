import { IsDateString, Matches } from 'class-validator';

export class SubmitNinDto {
  @Matches(/^\d{11}$/, { message: 'NIN must be exactly 11 digits' })
  nin: string;

  // ISO 'YYYY-MM-DD', same rules as SubmitBvnDto.dateOfBirth.
  @IsDateString(
    { strict: true },
    { message: 'dateOfBirth must be a valid date (YYYY-MM-DD)' },
  )
  dateOfBirth: string;
}
