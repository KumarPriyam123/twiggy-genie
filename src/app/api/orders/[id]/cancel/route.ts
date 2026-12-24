import { cancelOrder } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";

export const POST = route<{ id: string }>(async (request, { id }) => cancelOrder((await requireUser(request)).user, id));
