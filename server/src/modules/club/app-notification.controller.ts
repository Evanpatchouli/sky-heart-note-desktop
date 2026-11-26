import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsMongoId, IsOptional, Max, Min } from 'class-validator';
import { NumberedPageQuery } from '../../common/dto/numbered-page.dto';
import { checkOrigin, type SessionUser } from '../../auth/app-access';
import { AppAccess, AuthUser } from '../../auth/auth.decorator';
import Resp from '../../common/models/Resp';
import { HeaderAuthorization } from '../../decorators/header.decorator';
import { AppNotificationService } from './app-notification.service';
import { ClubDispatchPushService } from './club-dispatch-push.service';

function noticeId(value: unknown): string {
  if (typeof value !== 'string' || !isObjectIdOrHexString(value)) {
    throw new BadRequestException('通知标识格式无效');
  }
  return value;
}

class InboxQuery extends NumberedPageQuery {
  @IsOptional()
  @IsMongoId()
  after?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsIn(['normal', 'important'])
  kind?: 'normal' | 'important';
}

class AppNotificationController {
  constructor(
    protected readonly notices: AppNotificationService,
    protected readonly push: ClubDispatchPushService,
  ) {}

  @Get('notifications')
  async list(@Req() req: Request, @AuthUser() user: SessionUser, @Query() query: InboxQuery) {
    checkOrigin(req, user.app, true);
    if (query.after && (query.page !== undefined || query.pageSize !== undefined)) {
      throw new BadRequestException('页码与通知游标不能同时使用');
    }
    return Resp.success(await this.notices.list(user.app, user.id, query));
  }

  @Get('notifications/:id')
  async detail(@Req() req: Request, @AuthUser() user: SessionUser, @Param('id') id: string) {
    checkOrigin(req, user.app, true);
    return Resp.success(await this.notices.detail(user.app, user.id, noticeId(id)));
  }

  @Patch('notifications/:id/read')
  async markRead(@Req() req: Request, @AuthUser() user: SessionUser, @Param('id') id: string) {
    checkOrigin(req, user.app, true);
    return Resp.success(await this.notices.markRead(user.app, user.id, noticeId(id)));
  }

  @Get('notification-push')
  async status(@Req() req: Request, @AuthUser() user: SessionUser, @HeaderAuthorization() token: string) {
    checkOrigin(req, user.app, true);
    return Resp.success(await this.push.status(token, user.id, user.app));
  }

  @Put('notification-push')
  async enable(@Req() req: Request, @AuthUser() user: SessionUser, @HeaderAuthorization() token: string, @Body() body: unknown) {
    checkOrigin(req, user.app, true);
    return Resp.success(await this.push.enable(token, user.id, body, user.app));
  }

  @Delete('notification-push')
  async disable(@Req() req: Request, @AuthUser() user: SessionUser, @HeaderAuthorization() token: string, @Body() body: unknown) {
    checkOrigin(req, user.app, true);
    return Resp.success(await this.push.disable(token, user.id, body, user.app));
  }
}

@AppAccess('admin')
@Controller('admin')
export class AdminAppNotificationController extends AppNotificationController {
  constructor(notices: AppNotificationService, push: ClubDispatchPushService) { super(notices, push); }
}

@AppAccess('employee')
@Controller('employee')
export class EmployeeAppNotificationController extends AppNotificationController {
  constructor(notices: AppNotificationService, push: ClubDispatchPushService) { super(notices, push); }
}

@AppAccess('client')
@Controller('client')
export class ClientAppNotificationController extends AppNotificationController {
  constructor(notices: AppNotificationService, push: ClubDispatchPushService) { super(notices, push); }
}
