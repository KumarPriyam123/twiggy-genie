import { trackOrder } from "@/lib/commerce/orders";
import { requireUser, route } from "@/lib/http";

export const GET = route<{ id: string }>(async (request, { id }) => trackOrder((await requireUser(request)).user, id));
