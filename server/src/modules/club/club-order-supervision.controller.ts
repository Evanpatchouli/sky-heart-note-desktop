import { Controller, Get, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import type { SessionUser } from '../../auth/app-access';
import { AppAccess, AuthUser } from '../../auth/auth.decorator';
import Resp from '../../common/models/Resp';
import { ClubDashboardService } from './club-dashboard.service';
import { ClubOrderSupervisionQuery } from './club-order-supervision.dto';

@AppAccess('admin')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@Controller('admin/club/supervision')
export class ClubOrderSupervisionController {
  constructor(private readonly dashboardService: ClubDashboardService) {}

  @Get('orders')
  async orders(@AuthUser() actor: SessionUser, @Query() query: ClubOrderSupervisionQuery) {
    return Resp.success(await this.dashboardService.supervisionOrders(actor, query));
  }
}
