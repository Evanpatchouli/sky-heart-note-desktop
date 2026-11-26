import { Type } from 'class-transformer';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';

export class NumberedPageQuery {
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  page?: number;

  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export function numberedPage({ page, pageSize }: NumberedPageQuery) {
  if (page === undefined && pageSize === undefined) return undefined;
  const size = pageSize ?? 10;
  return { offset: ((page ?? 1) - 1) * size, size };
}
