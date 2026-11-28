import { IsMongoId, Matches, ValidateIf } from 'class-validator';

export class LinkGameAccountDto {
  @Matches(/^[a-f0-9]{32}$/)
  personalAccountId: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  suborderId?: string;
}
