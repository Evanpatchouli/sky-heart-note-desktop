import { CLUB_ID } from './club.schema';
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { IsIn, IsMongoId, ValidateIf } from 'class-validator';
import type { GiftClaimFilter } from '@sky-club/common';
import type { SessionUser } from '../../auth/app-access';
import { AppAccess, AuthUser } from '../../auth/auth.decorator';
import Resp from '../../common/models/Resp';
import { ClaimGiftDispatchDto, ConfigureGiftDispatchDto, ReassignGiftDispatchDto } from './club-gift-dispatch.dto';
import { ClubGiftDispatchService } from './club-gift-dispatch.service';
import { ClubGiftLive } from './club-gift-live';
import { ClubCursorPageQuery } from './club-order.dto';

class GiftClaimQuery extends ClubCursorPageQuery {
  @ValidateIf(input => input.filter !== undefined)
  @IsIn(['all', 'public', 'directed'])
  filter?: GiftClaimFilter;
}

class GiftCandidateQuery {
  @ValidateIf((_, value) => value !== undefined)
  @IsMongoId()
  suborderId?: string;
}

@AppAccess('employee')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@Controller('employee/club')
export class ClubGiftDispatchController {
  constructor(private readonly dispatch: ClubGiftDispatchService, private readonly live: ClubGiftLive) {}

  @Get('gift-candidates')
  async candidates(@AuthUser() user: SessionUser) {
    return Resp.success(await this.dispatch.candidates(CLUB_ID, user.id));
  }

  @Get('orders/:orderId/gift-dispatch')
  async preparation(@AuthUser() user: SessionUser, @Param('orderId') orderId: string) {
    return Resp.success(await this.dispatch.preparation(CLUB_ID, user.id, orderId));
  }

  @Post('orders/:orderId/gift-dispatch')
  async configure(@AuthUser() user: SessionUser, @Param('orderId') orderId: string,
    @Body() input: ConfigureGiftDispatchDto) {
    const result = await this.dispatch.configure(CLUB_ID, user.id, orderId, input);
    this.live.changed();
    return Resp.success(result);
  }

  @Post('orders/:orderId/gift-dispatch/reassign')
  async reassign(@AuthUser() user: SessionUser, @Param('orderId') orderId: string,
    @Body() input: ReassignGiftDispatchDto) {
    const result = await this.dispatch.reassign(CLUB_ID, user.id, orderId, input);
    this.live.changed();
    return Resp.success(result);
  }

  @Get('gift-claims')
  async list(@AuthUser() user: SessionUser, @Query() query: GiftClaimQuery) {
    return Resp.success(await this.dispatch.list(CLUB_ID, user.id, query));
  }

  @Get('gift-claims/:orderId')
  async detail(@AuthUser() user: SessionUser, @Param('orderId') orderId: string) {
    return Resp.success(await this.dispatch.detail(CLUB_ID, user.id, orderId));
  }

  @Get('gift-claims/:orderId/candidates')
  async candidateSnapshot(
    @AuthUser() user: SessionUser, @Param('orderId') orderId: string, @Query() query: GiftCandidateQuery,
  ) {
    return Resp.success(await this.dispatch.selectionView(CLUB_ID, user.id, orderId, query.suborderId));
  }

  @Get('gift-claims/:orderId/receipts/:requestId')
  async receipt(@AuthUser() user: SessionUser, @Param('orderId') orderId: string,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string) {
    return Resp.success(await this.dispatch.receipt(CLUB_ID, user.id, orderId, requestId.toLowerCase()));
  }

  @Post('gift-claims/:orderId')
  async claim(@AuthUser() user: SessionUser, @Param('orderId') orderId: string,
    @Body() input: ClaimGiftDispatchDto) {
    const result = await this.dispatch.claim(CLUB_ID, user.id, orderId, input);
    this.live.changed();
    return Resp.success(result);
  }
}
