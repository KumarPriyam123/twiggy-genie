import { getMenu } from "@/lib/commerce/catalog";
import { requireUser, route } from "@/lib/http";

export const GET = route<{ id: string }>(async (request, { id }) => getMenu((await requireUser(request)).user, id));
