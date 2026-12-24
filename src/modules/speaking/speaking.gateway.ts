import { Logger } from '@nestjs/common';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { SpeakingService, Wire } from './speaking.service';

interface Me { id: number; center: number; cid: string }

/** The open speaking pages. Rooms and rules are in the engine; this passes messages. */
@WebSocketGateway({ namespace: '/speaking', cors: { origin: '*' } })
export class SpeakingGateway implements OnGatewayConnection, OnGatewayDisconnect, Wire {
  @WebSocketServer() private io!: Namespace;
  /** One page per student: the newest. */
  private readonly socks = new Map<number, Socket>();
  private readonly told = new Map<number, NodeJS.Timeout>();

  private readonly log = new Logger('Speaking');

  constructor(private readonly svc: SpeakingService) {
    svc.attach(this);
  }

  async handleConnection(s: Socket) {
    const cid = String(s.handshake.auth?.cid || '').slice(0, 40);
    // Resolved before any message of this socket is handled.
    const ready = this.svc.enter(String(s.handshake.auth?.ticket || '')).catch(() => null);
    s.data.ready = ready;
    const p = await ready;
    if (!s.connected) return;
    if (!p || typeof p === 'string' || !cid) {
      s.emit('refused', { reason: typeof p === 'string' ? p : 'ticket' });
      return s.disconnect(true);
    }
    const me: Me = { id: p.id, center: p.center, cid };
    s.data.me = me;
    const old = this.socks.get(me.id);
    this.socks.set(me.id, s);
    if (old && old.id !== s.id) {
      if ((old.data.me as Me).cid !== cid) old.emit('refused', { reason: 'elsewhere' });
      old.disconnect(true);
    }
    s.join(`c${me.center}`);
    this.svc.engine.back(me.id, cid);
    s.emit('hello', { me: me.id, name: p.name, photo: p.photo });
    s.emit('state', this.svc.view(me.id));
    this.svc.lobby(me.center);
  }

  handleDisconnect(s: Socket) {
    const me = s.data.me as Me | undefined;
    if (!me || this.socks.get(me.id) !== s) return;
    this.socks.delete(me.id);
    this.svc.engine.lost(me.id);
    this.svc.lobby(me.center);
  }

  private async me(s: Socket): Promise<Me | null> {
    await s.data.ready;
    const now = Date.now();
    // Setting up five connections takes a few dozen messages; hundreds a second are not a person.
    if (now - (s.data.since || 0) > 10_000) Object.assign(s.data, { since: now, n: 0 });
    if (++s.data.n > 600) return null;
    const me = s.data.me as Me | undefined;
    return me && this.socks.get(me.id) === s ? me : null;
  }

  @SubscribeMessage('find')
  async find(@ConnectedSocket() s: Socket, @MessageBody() q: any) {
    const me = await this.me(s);
    if (!me || s.data.finding) return;
    s.data.finding = true;
    try {
      const no = await this.svc.find(me.id, me.center, me.cid, q);
      if (no) s.emit('refused', { reason: no });
      // Left while the database answered: nobody may be matched with an empty chair.
      if (!s.connected) this.svc.engine.lost(me.id);
    } finally {
      s.data.finding = false;
    }
  }

  @SubscribeMessage('leave')
  async leave(@ConnectedSocket() s: Socket) {
    const me = await this.me(s);
    if (me) this.svc.engine.leave(me.id, 'left');
  }

  @SubscribeMessage('start')
  async start(@ConnectedSocket() s: Socket) {
    const me = await this.me(s);
    if (me) this.svc.engine.startNow(me.id);
  }

  @SubscribeMessage('media')
  async media(@ConnectedSocket() s: Socket, @MessageBody() v: any) {
    const me = await this.me(s);
    if (me && v) this.svc.engine.media(me.id, v);
  }

  @SubscribeMessage('topic')
  async topic(@ConnectedSocket() s: Socket) {
    const me = await this.me(s);
    if (me) this.svc.engine.topic(me.id);
  }

  /** How someone's connections run (route, packets, whether sound plays), for the log. */
  @SubscribeMessage('diag')
  async diag(@ConnectedSocket() s: Socket, @MessageBody() q: any) {
    const me = await this.me(s);
    if (!me || !Array.isArray(q?.links) || (s.data.diags = (s.data.diags || 0) + 1) > 60) return;
    const text = (v: any) => String(v ?? '').replace(/[^\w.-]/g, '').slice(0, 24);
    const links = q.links.slice(0, 4).map((l: any) => `${text(l?.to)}:${text(l?.state)}/${text(l?.route)} got=${text(l?.got)} heard=${text(l?.heard)} sent=${text(l?.sent)} playing=${text(l?.playing)}`);
    this.log.log(`link ${me.id} mic=${text(q.mic)} silent=${text(q.silent)} ${links.join(' ')}`);
  }

  @SubscribeMessage('report')
  async report(@ConnectedSocket() s: Socket, @MessageBody() q: any) {
    const me = await this.me(s);
    return { ok: !!me && (await this.svc.report(me.id, me.center, q).catch(() => false)) };
  }

  /** Media set-up between two people of one started room; nothing else is passed on. */
  @SubscribeMessage('signal')
  async signalFrom(@ConnectedSocket() s: Socket, @MessageBody() q: any) {
    const me = await this.me(s);
    if (!me || !q?.data) return;
    const room = this.svc.engine.roomOf(me.id);
    const to = room?.members.get(Number(q.to));
    if (!room || room.state !== 'live' || !to || to.cid !== q.cid || JSON.stringify(q.data).length > 100_000) return;
    this.signal(to.person.id, { from: me.id, cid: me.cid, data: q.data });
  }

  /* Wire */

  state(id: number, view: any) {
    this.socks.get(id)?.emit('state', view);
  }

  signal(id: number, msg: any) {
    this.socks.get(id)?.emit('signal', msg);
  }

  /** At most twice a second per center. */
  lobby(center: number) {
    if (this.told.has(center)) return;
    this.told.set(center, setTimeout(() => {
      this.told.delete(center);
      this.io?.to(`c${center}`).emit('lobby', { online: this.online(center), ...this.svc.engine.counts(center) });
    }, 400));
  }

  online(center: number) {
    return this.io?.adapter?.rooms?.get(`c${center}`)?.size ?? 0;
  }

  centers() {
    return [...new Set([...this.socks.values()].map((s) => (s.data.me as Me).center))];
  }

  kick(center: number, reason: 'off' | 'blocked', id?: number) {
    for (const [who, s] of [...this.socks]) {
      if ((s.data.me as Me).center !== center || (id && who !== id)) continue;
      s.emit('refused', { reason });
      s.disconnect(true);
    }
  }
}
