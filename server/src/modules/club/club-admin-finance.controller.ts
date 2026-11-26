import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { USER_ID_PATTERN, type ClubLedgerAccount } from '@sky-club/common';
import type { SessionUser } from '../../auth/app-access';
import { NumberedPageQuery } from '../../common/dto/numbered-page.dto';
import { AppAccess, AuthUser } from '../../auth/auth.decorator';
import Resp from '../../common/models/Resp';
import { ClubAdminFinanceService } from './club-admin-finance.service';

class LedgerQuery extends NumberedPageQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['all', 'club', 'member'])
  account?: ClubLedgerAccount;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(USER_ID_PATTERN)
  memberUserId?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^[A-Za-z0-9_-]+$/)
  @MaxLength(512)
  after?: string;
}

@AppAccess('admin')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@Controller('admin/club/finance')
export class ClubAdminFinanceController {
  constructor(private readonly finance: ClubAdminFinanceService) {}

  @Get('overview')
  async overview(@AuthUser() actor: SessionUser) {
    return Resp.success(await this.finance.overview(actor));
  }

  @Get('ledger')
  async ledger(@AuthUser() actor: SessionUser, @Query() query: LedgerQuery) {
    return Resp.success(await this.finance.ledger(actor, query));
  }
}
