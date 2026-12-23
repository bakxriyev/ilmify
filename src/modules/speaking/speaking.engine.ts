/**
 * Who is looking for a partner, who sits in which room, and when a room closes. Everything lives in
 * memory (one API process); the service keeps the history in the database. No sockets here, so the
 * rules can be tested on their own.
 */
export type Gender = 'male' | 'female';
export type Want = 'any' | Gender;
export type EndReason = 'time' | 'alone' | 'left' | 'off' | 'blocked' | 'closed' | 'server';

export const SIZES = [2, 3, 4, 5];
export const TALK_MS = 15 * 60_000;
/** "Topildi!" is on screen this long before the talk begins. */
export const INTRO_MS = 3_500;
/** A room of 3 to 5 may begin with fewer people: anyone may start it after this, */
export const START_AFTER_MS = 20_000;
/** and it starts by itself after this. */
export const START_SELF_MS = 60_000;
/** Free seats of a started room are filled only this early in the talk. */
export const JOIN_UNTIL_MS = 5 * 60_000;
/** A lost connection keeps the seat this long. */
export const GRACE_MS = 25_000;
/** Two people who have just talked are not put together again right away. */
export const AGAIN_MS = 45_000;

export interface Person {
  id: number;
  center: number;
  name: string;
  photo: string | null;
  branchId: number | null;
  branch: string | null;
  gender: Gender;
  /** Reported by, or reported, this person: never together. */
  avoid: Set<number>;
}

export interface Member {
  person: Person;
  want: Want;
  /** The page load the member talks from: a new one means a new media connection. */
  cid: string;
  mic: boolean;
  cam: boolean;
  joinedAt: number;
  lostAt: number | null;
}

export interface Room {
  id: string;
  center: number;
  size: number;
  state: 'gather' | 'live';
  members: Map<number, Member>;
  createdAt: number;
  /** When the second person came in: the clock for starting with fewer. */
  pairAt: number | null;
  startsAt: number;
  endsAt: number;
  topic: number;
}

export interface Hooks {
  /** Someone in this room should be told how it looks now. */
  changed(room: Room): void;
  started(room: Room): void;
  joined(room: Room, m: Member): void;
  /** `room.members` no longer holds the member. */
  gone(room: Room, m: Member, reason: EndReason): void;
  ended(room: Room, reason: EndReason): void;
  lobby(center: number): void;
}

const fits = (m: Member, o: Member) =>
  m.person.id !== o.person.id &&
  (m.want === 'any' || m.want === o.person.gender) &&
  (o.want === 'any' || o.want === m.person.gender) &&
  !m.person.avoid.has(o.person.id) &&
  !o.person.avoid.has(m.person.id);

export class SpeakingEngine {
  readonly rooms = new Map<string, Room>();
  private readonly seat = new Map<number, string>();
  private readonly met = new Map<string, number>();
  private n = 0;

  constructor(
    private readonly on: Hooks,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  roomOf(id: number): Room | null {
    return this.rooms.get(this.seat.get(id) || '') || null;
  }

  find(person: Person, want: Want, size: number, cid: string, media: { mic: boolean; cam: boolean }) {
    this.leave(person.id, 'left');
    const now = this.now();
    const m: Member = { person, want, cid, ...media, joinedAt: now, lostAt: null };
    const room = this.pick([m], size, person.center) || this.open(person.center, size);
    this.sit(room, m);
    return room;
  }

  leave(id: number, reason: EndReason) {
    const room = this.roomOf(id);
    if (!room) return;
    const m = room.members.get(id)!;
    const now = this.now();
    room.members.delete(id);
    this.seat.delete(id);
    if (room.state === 'live') for (const o of room.members.keys()) this.met.set(pair(id, o), now + AGAIN_MS);
    this.on.gone(room, m, reason);
    if (room.state === 'live' && room.members.size < 2) this.close(room, 'alone');
    else if (room.members.size === 0) this.drop(room);
    else {
      if (room.members.size < 2) room.pairAt = null;
      this.on.changed(room);
    }
    this.on.lobby(room.center);
  }

  /** Everyone out. */
  close(room: Room, reason: EndReason) {
    if (!this.rooms.has(room.id)) return;
    const now = this.now();
    const left = [...room.members.values()];
    for (const [i, a] of left.entries()) for (const b of left.slice(i + 1)) this.met.set(pair(a.person.id, b.person.id), now + AGAIN_MS);
    room.members.clear();
    for (const m of left) {
      this.seat.delete(m.person.id);
      this.on.gone(room, m, reason);
    }
    this.drop(room, reason);
    this.on.lobby(room.center);
  }

  closeCenter(center: number, reason: EndReason) {
    for (const r of [...this.rooms.values()]) if (r.center === center) this.close(r, reason);
  }

  /** "Start now" in a room that is still waiting for more people. */
  startNow(id: number): boolean {
    const r = this.roomOf(id);
    if (!r || r.state !== 'gather' || r.members.size < 2 || !r.pairAt || this.now() - r.pairAt < START_AFTER_MS) return false;
    this.start(r);
    return true;
  }

  media(id: number, v: { mic?: boolean; cam?: boolean }) {
    const r = this.roomOf(id);
    const m = r?.members.get(id);
    if (!r || !m) return;
    if (typeof v.mic === 'boolean') m.mic = v.mic;
    if (typeof v.cam === 'boolean') m.cam = v.cam;
    this.on.changed(r);
  }

  /** The next question, for the whole room. */
  topic(id: number) {
    const r = this.roomOf(id);
    if (!r || r.state !== 'live') return;
    r.topic += 1;
    this.on.changed(r);
  }

  lost(id: number) {
    const r = this.roomOf(id);
    if (!r) return;
    if (r.state === 'gather') return this.leave(id, 'left');
    r.members.get(id)!.lostAt = this.now();
    this.on.changed(r);
  }

  back(id: number, cid: string): Room | null {
    const r = this.roomOf(id);
    const m = r?.members.get(id);
    if (!r || !m) return null;
    m.lostAt = null;
    m.cid = cid;
    this.on.changed(r);
    return r;
  }

  /** Once a second. */
  tick() {
    const now = this.now();
    for (const r of [...this.rooms.values()]) {
      if (r.state === 'live') {
        if (now >= r.endsAt) this.close(r, 'time');
        else for (const m of [...r.members.values()]) if (m.lostAt && now - m.lostAt > GRACE_MS) this.leave(m.person.id, 'left');
      } else if (r.pairAt && now - r.pairAt >= START_SELF_MS) this.start(r);
    }
    // Waiting rooms join each other: people meet again after a pause, or a seat freed up elsewhere.
    for (const r of [...this.rooms.values()]) {
      if (r.state !== 'gather' || !this.rooms.has(r.id)) continue;
      const people = [...r.members.values()];
      const into = this.pick(people, r.size, r.center, r);
      if (!into) continue;
      this.drop(r);
      for (const m of people) this.sit(into, m);
    }
    for (const [k, until] of this.met) if (until <= now) this.met.delete(k);
  }

  counts(center: number) {
    const waiting: Record<number, number> = { 2: 0, 3: 0, 4: 0, 5: 0 };
    let talking = 0;
    for (const r of this.rooms.values()) {
      if (r.center !== center) continue;
      if (r.state === 'live') talking += r.members.size;
      else waiting[r.size] += r.members.size;
    }
    return { waiting, talking };
  }

  /** Topics have four questions each: a room begins with the first one of a random topic. */
  private roll = () => Math.floor(this.random() * 25_000) * 4;

  /** A room these people may enter together, at random; people of other branches come first. */
  private pick(who: Member[], size: number, center: number, not?: Room): Room | null {
    const now = this.now();
    let best: Room[] = [];
    let top = -1;
    for (const r of this.rooms.values()) {
      if (r === not || r.center !== center || r.size !== size || r.members.size + who.length > size) continue;
      if (r.state === 'live' && now - r.startsAt > JOIN_UNTIL_MS) continue;
      const seated = [...r.members.values()];
      const ok = who.every((m) => seated.every((o) => fits(m, o) && !((this.met.get(pair(m.person.id, o.person.id)) ?? 0) > now)));
      if (!ok) continue;
      const far = who.some((m) => seated.some((o) => o.person.branchId !== m.person.branchId)) ? 1 : 0;
      // Fuller rooms first, so that they start; then other branches; then chance.
      const score = seated.length * 2 + far;
      if (score > top) [top, best] = [score, [r]];
      else if (score === top) best.push(r);
    }
    return best.length ? best[Math.floor(this.random() * best.length)] : null;
  }

  private open(center: number, size: number): Room {
    const now = this.now();
    const room: Room = {
      id: `${now.toString(36)}-${(++this.n).toString(36)}`, center, size, state: 'gather', members: new Map(),
      createdAt: now, pairAt: null, startsAt: 0, endsAt: 0, topic: this.roll(),
    };
    this.rooms.set(room.id, room);
    return room;
  }

  private sit(room: Room, m: Member) {
    room.members.set(m.person.id, m);
    this.seat.set(m.person.id, room.id);
    if (room.state === 'live') this.on.joined(room, m);
    else if (room.members.size === room.size) {
      this.start(room);
      return;
    } else if (room.members.size >= 2 && !room.pairAt) room.pairAt = this.now();
    this.on.changed(room);
    this.on.lobby(room.center);
  }

  private start(room: Room) {
    const now = this.now();
    room.state = 'live';
    room.startsAt = now + INTRO_MS;
    room.endsAt = room.startsAt + TALK_MS;
    this.on.started(room);
    this.on.changed(room);
    this.on.lobby(room.center);
  }

  private drop(room: Room, reason: EndReason = 'left') {
    this.rooms.delete(room.id);
    if (room.state === 'live') this.on.ended(room, reason);
  }
}

const pair = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
