export type ErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_INPUT"
  | "EMAIL_TAKEN"
  | "RESTAURANT_NOT_FOUND"
  | "DISH_NOT_FOUND"
  | "ORDER_NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_DELIVERY_AREA"
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "DIFFERENT_RESTAURANT"
  | "NOT_IN_CART"
  | "CART_EMPTY"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "SECOND_CONFIRMATION_REQUIRED"
  | "CANNOT_CANCEL";

const HTTP_STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHORIZED: 401,
  INVALID_INPUT: 400,
  RESTAURANT_NOT_FOUND: 404,
  DISH_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  NOT_IN_CART: 404,
};

/** A rule said no. The message is written for the person ordering; details are for the agent. */
export class TwiggyError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }

  /** Anything not listed above is a conflict with a business rule. */
  get httpStatus(): number {
    return HTTP_STATUS[this.code] ?? 409;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}
