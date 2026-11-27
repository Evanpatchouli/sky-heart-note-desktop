import { Controller, Get, Param, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { BUSINESS_DATE_PATTERN, type DashboardMetric, type DashboardOrderQuery, type DashboardPeriod } from '@sky-club/common';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Length, Matches, ValidateIf } from 'class-validator';
import type { SessionUser } from '../../auth/app-access';
import { AppAccess, AuthUser } from '../../auth/auth.decorator';
import Resp from '../../common/models/Resp';
import { ClubDashboardService } from './club-dashboard.service';
import { ClubOrderIdentityQuery } from './club-order-supervision.dto';

class DashboardViewQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['snapshot'])
  view?: 'snapshot';
}

class DashboardPeriodQuery implements DashboardPeriod {
  @Matches(BUSINESS_DATE_PATTERN)
  startDate: string;

  @Matches(BUSINESS_DATE_PATTERN)
  endDate: string;
}

export class ClubDashboardOrderQuery extends ClubOrderIdentityQuery implements DashboardOrderQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['all', 'pending_dispatch', 'claimable', 'fulfilled', 'received', 'action_required', 'attention', 'ready_to_close'] satisfies DashboardMetric[])
  metric?: DashboardMetric;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 120)
  q?: string;
}

@AppAccess('admin')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@Controller('admin/club/dashboard')
export class ClubDashboardController {
  constructor(private readonly dashboardService: ClubDashboardService) {}

  @Get()
  async dashboard(@AuthUser() actor: SessionUser, @Query() query: DashboardViewQuery) {
    return Resp.success(await this.dashboardService.dashboard(actor, query.view));
  }

  @Get('analytics')
  async analytics(@AuthUser() actor: SessionUser, @Query() query: DashboardPeriodQuery) {
    return Resp.success(await this.dashboardService.periodAnalytics(actor, query));
  }

  @Get('orders')
  async orders(@AuthUser() actor: SessionUser, @Query() query: ClubDashboardOrderQuery) {
    return Resp.success(await this.dashboardService.list(actor, query));
  }

  @Get('orders/:id')
  async order(@AuthUser() actor: SessionUser, @Param('id') id: string) {
    return Resp.success(await this.dashboardService.detail(actor, id));
  }
}
