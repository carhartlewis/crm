import { RELAY_QUEUE_BATCHES, RelayCongested, type RelayFrame } from "@comp/core/browser-relay";
import { sharedSubscriptions, wakeChannel, type RelaySide, type RelayStore } from "./relay.ts";

/** The Redis relay store's rules in memory, for tests. */
export function createMemoryRelayStore() {
  const sequences = new Map<string, number>();
  const queues = new Map<string, [number, RelayFrame[]][]>();
  const listeners = new Map<string, () => void>();
  const published: string[] = [];
  const kept: string[] = [];
  const rotations = new Map<string, string>();

  const queue = (session: string, lease: string, side: RelaySide) => {
    const name = `${session}:${lease}:${side}`;
    const found = queues.get(name) ?? [];
    queues.set(name, found);

    return found;
  };

  const subscribe = sharedSubscriptions({
    subscribe: async (channel, listener) => {
      listeners.set(channel, listener);
    },
    unsubscribe: async (channel) => {
      listeners.delete(channel);
    },
  });

  const store: RelayStore = {
    async up(session, side, packet) {
      const name = `${session}:${packet.lease}:${side}`;
      const last = sequences.get(name) ?? 0;

      if (packet.seq > last) {
        if (packet.seq !== last + 1) throw new Error("relay sequence gap");
        const mine = queue(session, packet.lease, side);

        if (mine.length >= RELAY_QUEUE_BATCHES) throw new RelayCongested("congested");
        mine.push([packet.seq, packet.frames]);
        sequences.set(name, packet.seq);
        const channel = wakeChannel(session, packet.lease, side);
        published.push(channel);
        listeners.get(channel)?.();

        return { ack: packet.seq };
      }

      return { ack: last };
    },
    async down(session, side, packet) {
      const theirs = queue(session, packet.lease, side === "desktop" ? "sandbox" : "desktop");

      while (theirs[0] && theirs[0][0] <= packet.ack) theirs.shift();
      const head = theirs[0];

      return head
        ? { lease: packet.lease, seq: head[0], frames: head[1] }
        : { lease: packet.lease, seq: packet.ack, frames: [] };
    },
    subscribe,
    async keep(session, lease) {
      kept.push(`${session}:${lease}`);
    },
    async pristine(session, lease) {
      return (
        (sequences.get(`${session}:${lease}:desktop`) ?? 0) === 0 &&
        (sequences.get(`${session}:${lease}:sandbox`) ?? 0) === 0
      );
    },
    async rotate(session, lease) {
      rotations.set(session, lease);
    },
    async rotating(session, lease) {
      return rotations.get(session) === lease;
    },
  };

  return { store, listeners, published, kept };
}
