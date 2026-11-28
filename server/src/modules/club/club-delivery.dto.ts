import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { BUSINESS_DATE_PATTERN, PRICING_PERIODS } from '@sky-club/common';
import { ClubCursorPageQuery } from './club-order.dto';

export const OBSERVED_PERIODS = [...PRICING_PERIODS, 'unconfirmed'] as const;
export type ObservedPeriod = (typeof OBSERVED_PERIODS)[number];

export class DailyReportHistoryQuery extends ClubCursorPageQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  suborderId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(BUSINESS_DATE_PATTERN)
  @IsISO8601({ strict: true })
  businessDate?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['daily', 'supplement', 'correction'])
  kind?: 'daily' | 'supplement' | 'correction';
}

class DailyReportLineDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  shareId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  suborderId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(OBSERVED_PERIODS)
  period?: ObservedPeriod;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  quoteSegment?: number;

  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  giftTimes: number;

  @ValidateIf((_, value) => value != null)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  receivedHearts?: number | null;
}

class ReportObservationDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @IsUUID('4')
  requestId: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  suborderId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => DailyReportLineDto)
  lines: DailyReportLineDto[];
}

export class CreateDailyReportDto extends ReportObservationDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  businessDate: string;

  @IsIn(['daily', 'supplement'])
  kind: 'daily' | 'supplement';

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf(
    (input: CreateDailyReportDto, value) =>
      input.kind === 'supplement' || value !== undefined,
  )
  @IsString()
  @Matches(/\S/)
  @MaxLength(240)
  reason?: string;
}

export class CreateReportCorrectionDto extends ReportObservationDto {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER - 1)
  expectedVersion: number;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/\S/)
  @MaxLength(240)
  reason: string;
}
