import { setTimeout as sleep } from "node:timers/promises";
import { trackOrder, type Order } from "@/lib/commerce/orders";
import { eventStream, requireUser, route } from "@/lib/http";

export const maxDuration = 300;

const POLL_MS = 2000;
/** Close a little before the platform would. EventSource reconnects on its own and carries on. */
const STREAM_MS = 280_000;

/** Pushes the order to the browser each time its status changes, until it is finished. */
export const GET = route<{ id: string }>(async (request, { id }) => {
  const { user } = await requireUser(request);
  let order = await trackOrder(user, id); // outside the stream, so an unknown id is a normal 404
  return eventStream<Order>(async (send, signal) => {
    const stopAt = Date.now() + STREAM_MS;
    send(order);
    while (!signal.aborted && Date.now() < stopAt && order.status !== "DELIVERED" && order.status !== "CANCELLED") {
      await sleep(POLL_MS);
      const latest = await trackOrder(user, id);
      if (latest.status !== order.status) send(latest);
      order = latest;
    }
  }, request.signal);
});
