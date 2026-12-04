import { handleRequest, Room, type RelayLog } from "./relay";
import { SqlRoomStore } from "./sqlstore";

/**
 * The Cloudflare Worker: the front door runs in the Worker, each room is one SQLite-backed Durable Object
 * (`MailboxRoom`, addressed by `idFromName(room)`), so one room's calls run one at a time with strong consistency.
 * Expiry runs on the room's alarm, set to the next time a note or the room itself expires.
 */

interface Env {
  ROOMS: DurableObjectNamespace;
}

/** One JSON line per request, read with `npx wrangler tail`. Only the first 6 characters of the room id, never the bearer, a body or an IP. */
const log: RelayLog = (line) => console.log(JSON.stringify(line));

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, (room, req) => env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req), log);
  },
} satisfies ExportedHandler<Env>;

export class MailboxRoom {
  private readonly store: SqlRoomStore;
  private readonly room: Room;
  /** The alarm as last read or set; undefined until read once in this instance. */
  private alarmAt: number | null | undefined;

  constructor(
    private readonly ctx: DurableObjectState,
    _env: Env,
  ) {
    this.store = new SqlRoomStore(ctx.storage.sql, (fn) => ctx.storage.transactionSync(fn));
    this.room = new Room(this.store);
  }

  async fetch(request: Request): Promise<Response> {
    const res = await this.room.handle(request);
    await this.schedule();
    return res;
  }

  async alarm(): Promise<void> {
    this.alarmAt = null; // a fired alarm is gone
    this.room.expire();
    await this.schedule();
  }

  /** Sets the alarm to the next expiry, or deletes the object's storage when the room holds nothing. */
  private async schedule(): Promise<void> {
    const next = this.room.nextExpiry();
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.store.reset();
      this.alarmAt = null;
      return;
    }
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt !== next) {
      await this.ctx.storage.setAlarm(next);
      this.alarmAt = next;
    }
  }
}
