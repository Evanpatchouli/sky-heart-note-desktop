import { HttpException, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { AppSessionService } from '../../auth/app-session.service';
import { appOrigins } from '../../auth/app-access';
import { ClubDirectoryService } from './club-directory.service';
import { ClubGiftDispatchService, type SelectionCommand } from './club-gift-dispatch.service';
import { CLUB_ID } from './club.schema';

const room = (id: string) => `gift-chat:${id}`;
const orderId = /^[a-f0-9]{24}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const shortId = /^[A-Z0-9]{4}$/;

function parseCommand(input: Record<string, unknown>): SelectionCommand | undefined {
  const { action, requestId, dailyGiftTimes, userId, selected, revision, actualReceivedHearts } = input;
  if (action === 'apply' && typeof requestId === 'string' && uuid.test(requestId) &&
      typeof dailyGiftTimes === 'number' && Number.isSafeInteger(dailyGiftTimes) && dailyGiftTimes > 0 &&
      (actualReceivedHearts === undefined || typeof actualReceivedHearts === 'number' &&
        Number.isSafeInteger(actualReceivedHearts) && actualReceivedHearts >= 0))
    return { action, requestId, dailyGiftTimes, actualReceivedHearts };
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return;
  if (action === 'auto') return { action, revision };
  if (action === 'select' && typeof userId === 'string' && shortId.test(userId) && typeof selected === 'boolean')
    return { action, revision, userId, selected };
  if (action === 'confirm' && typeof requestId === 'string' && uuid.test(requestId))
    return { action, revision, requestId };
}

function chatContent(input: Record<string, unknown>) {
  if (input.kind === 'text' && typeof input.content === 'string' && input.content.length <= 2000 && input.content.trim())
    return { kind: input.kind, content: input.content.trim() };
  if (input.kind !== 'image' || typeof input.content !== 'string' || input.content.length > 700_000) return;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.content);
  if (!match) return;
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : match[1] === 'jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (valid) return { kind: input.kind, content: input.content };
}

@Injectable()
export class ClubGiftLive implements OnModuleDestroy {
  private io?: Server;

  constructor(private readonly sessions: AppSessionService, private readonly directory: ClubDirectoryService,
    private readonly dispatch: ClubGiftDispatchService) {}

  attach(server: HttpServer) {
    this.io = new Server(server, {
      path: '/api/gift-live', maxHttpBufferSize: 750_000,
      cors: { origin: appOrigins().employee },
      allowRequest: (req, callback) => callback(null, req.headers.origin === appOrigins().employee ||
        (!req.headers.origin && req.headers['sec-fetch-site'] === 'same-origin')),
    });
    this.io.use((socket, next) => {
      void this.actor(socket).then(() => next(), () => next(new Error('团员登录已失效')));
    });
    this.io.on('connection', socket => this.connect(socket));
  }

  onModuleDestroy() {
    this.io?.disconnectSockets(true);
    this.io?.engine.close();
  }

  changed() {
    this.io?.emit('gift:changed');
  }

  private async actor(socket: Pick<Socket, 'handshake'>) {
    const token: unknown = socket.handshake.auth.token;
    if (typeof token !== 'string' || token.length > 1024) throw new Error('无效会话');
    const user = await this.sessions.authenticate(token);
    if (user.app !== 'employee') throw new Error('无效会话');
    await this.directory.requireMember(CLUB_ID, user.id);
    return user;
  }

  private connect(socket: Socket) {
    let rooms = new Set<string>();
    let busy = false;
    let lastChat = 0;
    const sent = new Set<string>();
    const handle = (event: string, run: (input: Record<string, unknown>) => Promise<unknown>) => {
      socket.on(event, (value: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return ack({ error: '请求格式无效' });
        void run(value as Record<string, unknown>).then(data => ack({ data }), error =>
          ack({ error: error instanceof HttpException ? error.message : '操作未完成，请重试' }));
      });
    };
    handle('gift:watch', async ({ ids }) => {
      if (!Array.isArray(ids) || ids.length > 105 || ids.some(id => typeof id !== 'string' || !orderId.test(id)))
        throw new Error('无效订单列表');
      if (busy) throw new Error('正在更新订阅');
      busy = true;
      try {
        const user = await this.actor(socket);
        const next = new Set(await this.dispatch.roomOrders(CLUB_ID, user.id, ids));
        if (!socket.connected) return [];
        for (const id of rooms) if (!next.has(id)) await socket.leave(room(id));
        for (const id of next) if (!socket.rooms.has(room(id))) await socket.join(room(id));
        rooms = next;
        return [...next];
      } finally { busy = false; }
    });
    handle('gift:view', async ({ id, suborderId }) => {
      if (typeof id !== 'string' || !orderId.test(id) ||
          (suborderId !== undefined && (typeof suborderId !== 'string' || !orderId.test(suborderId.toLowerCase()))))
        throw new Error('无效订单');
      return this.dispatch.selectionView(CLUB_ID, (await this.actor(socket)).id, id, suborderId);
    });
    handle('gift:select', async ({ id, index, segmentIndex = index, suborderId, ...input }) => {
      const command = parseCommand(input);
      if (typeof id !== 'string' || !orderId.test(id) || !command ||
          (index !== undefined && index !== segmentIndex) ||
          (segmentIndex !== undefined && (typeof segmentIndex !== 'number' || !Number.isSafeInteger(segmentIndex) || segmentIndex < 0)) ||
          (suborderId !== undefined && (typeof suborderId !== 'string' || !orderId.test(suborderId.toLowerCase()))) ||
          (segmentIndex === undefined && suborderId === undefined))
        throw new Error('无效分配请求');
      const user = await this.actor(socket);
      await this.dispatch.selectApplicant(CLUB_ID, user.id, id, { segmentIndex, suborderId }, command);
      this.changed();
      return this.dispatch.selectionView(CLUB_ID, user.id, id);
    });
    handle('gift:chat', async ({ id, messageId, ...input }) => {
      const content = chatContent(input);
      if (typeof id !== 'string' || !socket.rooms.has(room(id)) || typeof messageId !== 'string' || !uuid.test(messageId) || !content)
        throw new Error('无效消息');
      const key = `${id}:${messageId}`;
      const replay = sent.has(key);
      if (!replay) {
        if (Date.now() - lastChat < 350) throw new Error('发送过快');
        lastChat = Date.now();
      }
      const user = await this.actor(socket);
      await this.dispatch.roomOrder(CLUB_ID, user.id, id);
      if (replay) return true;
      const recipients = await this.io!.in(room(id)).fetchSockets();
      const allowed = await Promise.all(recipients.map(async recipient => {
        if (recipient.id === socket.id) return recipient;
        try {
          const member = await this.actor(recipient);
          await this.dispatch.roomOrder(CLUB_ID, member.id, id);
          return recipient;
        } catch (error) {
          if (error instanceof HttpException && [401, 403, 404].includes(error.getStatus())) {
            await recipient.leave(room(id));
            recipient.emit('gift:room-left', id);
          }
          return undefined;
        }
      }));
      const message = { id, messageId, ...content, userId: user.id, nickname: user.nickname || user.id, time: Date.now() };
      for (const recipient of allowed) recipient?.emit('gift:message', message);
      sent.add(key);
      if (sent.size > 500) sent.delete(sent.values().next().value!);
      return true;
    });
  }
}
