import { AGAIN_MS, GRACE_MS, INTRO_MS, JOIN_UNTIL_MS, Person, Room, SpeakingEngine, START_AFTER_MS, START_SELF_MS, TALK_MS, Want } from './speaking.engine';

let t = 0;
let log: string[] = [];
let e: SpeakingEngine;
const person = (id: number, over: Partial<Person> = {}): Person => ({
  id, center: 1, name: `P${id}`, photo: null, branchId: 1, branch: 'A', gender: id % 2 ? 'male' : 'female', avoid: new Set(), ...over,
});
const find = (p: Person, size = 2, want: Want = 'any') => e.find(p, want, size, `c${p.id}`, { mic: true, cam: false });
const ids = (r: Room | null) => (r ? [...r.members.keys()].sort() : null);
const run = (ms: number) => {
  for (let left = ms; left > 0; left -= 1000) {
    t += Math.min(1000, left);
    e.tick();
  }
};

beforeEach(() => {
  t = 1_000_000;
  log = [];
  e = new SpeakingEngine(
    {
      changed: () => {}, lobby: () => {},
      started: (r) => log.push(`start ${ids(r)}`),
      joined: (_r, m) => log.push(`join ${m.person.id}`),
      gone: (_r, m, why) => log.push(`gone ${m.person.id} ${why}`),
      ended: (_r, why) => log.push(`end ${why}`),
    },
    () => t,
  );
});

describe('speaking rooms', () => {
  it('puts two people together and stops at 15 minutes', () => {
    find(person(1));
    expect(e.roomOf(1)!.state).toBe('gather');
    find(person(2));
    expect(e.roomOf(1)!.state).toBe('live');
    expect(ids(e.roomOf(2))).toEqual([1, 2]);
    run(INTRO_MS + TALK_MS - 1000);
    expect(e.roomOf(1)).not.toBeNull();
    run(2000);
    expect(e.roomOf(1)).toBeNull();
    expect(log.slice(-3)).toEqual(['gone 1 time', 'gone 2 time', 'end time']);
  });

  it('never mixes centers or room sizes', () => {
    find(person(1));
    find(person(2, { center: 2 }));
    find(person(3), 3);
    run(5000);
    expect([1, 2, 3].map((i) => e.roomOf(i)!.members.size)).toEqual([1, 1, 1]);
  });

  it('respects both sides’ choice of gender', () => {
    find(person(1), 2, 'male'); // a boy who wants a boy
    find(person(2)); // a girl, anyone
    expect(e.roomOf(1)!.members.size).toBe(1);
    find(person(3), 2, 'female'); // a boy who wants a girl: gets 2, not 1
    expect(ids(e.roomOf(3))).toEqual([2, 3]);
    find(person(5)); // a boy, anyone: gets 1
    expect(ids(e.roomOf(5))).toEqual([1, 5]);
  });

  it('checks gender against everyone in a bigger room', () => {
    find(person(1), 3);
    find(person(2), 3);
    find(person(4), 3, 'female'); // room already has a boy
    expect(ids(e.roomOf(4))).toEqual([4]);
  });

  it('prefers another branch', () => {
    find(person(1), 2, 'female');
    find(person(3, { branchId: 2 }), 2, 'female');
    for (const id of [1, 3]) expect(e.roomOf(id)!.members.size).toBe(1);
    find(person(2));
    expect(ids(e.roomOf(2))).toEqual([2, 3]);
  });

  it.each([3, 4, 5])('starts a room of %i when it is full', (size) => {
    for (let i = 1; i < size; i++) find(person(i), size);
    expect(e.roomOf(1)!.state).toBe('gather');
    find(person(size), size);
    expect(e.roomOf(1)!.state).toBe('live');
    expect(e.roomOf(1)!.members.size).toBe(size);
  });

  it('lets a waiting room begin with fewer, and fills it afterwards', () => {
    find(person(1), 4);
    find(person(2), 4);
    expect(e.startNow(1)).toBe(false);
    run(START_AFTER_MS);
    expect(e.startNow(2)).toBe(true);
    find(person(3), 4);
    expect(ids(e.roomOf(3))).toEqual([1, 2, 3]);
    run(JOIN_UNTIL_MS + INTRO_MS + 2000);
    find(person(4), 4);
    expect(ids(e.roomOf(4))).toEqual([4]);
  });

  it('starts by itself after a minute with two, never with one', () => {
    find(person(1), 5);
    run(START_SELF_MS * 2);
    expect(e.roomOf(1)!.state).toBe('gather');
    find(person(2), 5);
    run(START_SELF_MS);
    expect(e.roomOf(1)!.state).toBe('live');
  });

  it('ends a talk when one person is left', () => {
    find(person(1), 3); find(person(2), 3); find(person(3), 3);
    e.leave(1, 'left');
    expect(ids(e.roomOf(2))).toEqual([2, 3]);
    e.leave(2, 'left');
    expect(e.roomOf(3)).toBeNull();
    expect(log.slice(-2)).toEqual(['gone 3 alone', 'end alone']);
  });

  it('does not repeat the same pair at once, but does later', () => {
    find(person(1)); find(person(2));
    e.leave(1, 'left');
    find(person(1)); find(person(2));
    expect(e.roomOf(1)!.members.size).toBe(1);
    run(AGAIN_MS + 1000);
    expect(ids(e.roomOf(1))).toEqual([1, 2]);
  });

  it('never seats a reported person with the reporter', () => {
    find(person(1, { avoid: new Set([2]) }));
    find(person(2));
    run(AGAIN_MS * 3);
    expect(e.roomOf(1)!.members.size).toBe(1);
  });

  it('keeps the seat through a short loss of connection', () => {
    find(person(1)); find(person(2));
    e.lost(1);
    run(GRACE_MS - 2000);
    expect(e.back(1, 'new')).not.toBeNull();
    run(GRACE_MS * 2);
    expect(ids(e.roomOf(1))).toEqual([1, 2]);
    e.lost(1);
    run(GRACE_MS + 2000);
    expect(e.roomOf(2)).toBeNull();
  });

  it('frees a waiting seat as soon as the connection is lost', () => {
    find(person(1));
    e.lost(1);
    find(person(2));
    expect(ids(e.roomOf(2))).toEqual([2]);
  });

  it('closes everything of a center that was switched off', () => {
    find(person(1)); find(person(2)); find(person(3)); find(person(9, { center: 2 }));
    e.closeCenter(1, 'off');
    expect(e.rooms.size).toBe(1);
  });

  it('holds together with a crowd coming and going', () => {
    const wants: Want[] = ['any', 'any', 'male', 'female'];
    for (let step = 0; step < 6000; step++) {
      const id = 1 + Math.floor(Math.random() * 60);
      if (Math.random() < 0.6) find(person(id, { center: 1 + (id % 2), branchId: id % 3 }), 2 + Math.floor(Math.random() * 4), wants[id % 4]);
      else if (Math.random() < 0.5) e.leave(id, 'left');
      else e.lost(id);
      run(1000);
      const seen = new Set<number>();
      const wrong: string[] = [];
      const must = (ok: boolean, what: string) => ok || wrong.push(`${what} at step ${step}`);
      for (const r of e.rooms.values()) {
        must(r.members.size > (r.state === 'live' ? 1 : 0) && r.members.size <= r.size, 'size');
        for (const m of r.members.values()) {
          must(!seen.has(m.person.id) && e.roomOf(m.person.id) === r, 'one seat each');
          seen.add(m.person.id);
          must(m.person.center === r.center, 'center');
          for (const o of r.members.values()) must(o === m || m.want === 'any' || o.person.gender === m.want, 'gender');
        }
      }
      if (wrong.length) throw new Error(wrong.join(', '));
    }
  });
});
