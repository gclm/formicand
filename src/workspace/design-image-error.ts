import { object } from "./design-document.js";

export type ImageDiagnostic = {
  status: number;
  code?: string;
  type?: string;
  message: string;
  requestId?: string;
  retryAfterSeconds?: number;
};

// A provider may echo credentials, prompts or signed URLs in any error field.
// Carry only known identifiers and local summaries into the agent's context.
const reasons = new Map([
  ["credit_balance_exhausted", "The organization's API credit balance is exhausted."],
  ["organization_usage_limit_exceeded", "Organization usage limit reached."],
  ["organization_spend_limit_exceeded", "Organization spend limit reached."],
  ["project_spend_limit_exceeded", "Project spend limit reached."],
  ["api_key_spend_limit_exceeded", "API key spend limit reached."],
  ["billing_hard_limit_reached", "Billing hard limit reached."],
  ["insufficient_quota", "Insufficient quota. Check the key's organization, project and billing limits."],
  ["rate_limit_exceeded", "Rate limit reached."],
  ["rate_limit_error", "The provider requested a slower request rate."],
  ["invalid_api_key", "The provider rejected the API key."],
  ["model_not_found", "Check the model ID and access to it."],
  ["content_policy_violation", "The provider rejected the image under its content policy."]
]);
const types = new Set([
  "images",
  "tokens",
  "requests",
  "invalid_request_error",
  "image_generation_user_error",
  "server_error"
]);

function summary(status: number, code: string | undefined, type: string | undefined, message: unknown) {
  // One broad type (insufficient_quota) covers several different limits.
  const specific = (code && reasons.get(code)) || (type && reasons.get(type));
  if (specific) return specific;
  if (status === 429 && typeof message === "string") {
    if (/^rate limit reached for .{1,256} on (?:requests|tokens|images) per min(?:ute)?\b/i.test(message))
      return "Rate limit reached.";
    if (
      /^you exceeded your current quota(?:[.]$|, please check your plan and billing details)/i.test(message)
    )
      return reasons.get("insufficient_quota")!;
  }
  return "The provider did not specify a recognized cause.";
}

// Gateways can reflect a bearer credential in an otherwise valid request ID.
// Keep the header only on this receipt, never on the saved image record.
function requestId(value: string | null, token?: string) {
  if (!value || (token && value.includes(token))) return;
  if (/(?:^|[_-])(?:sk|sess|org|proj|bearer|token|secret|api[_-]?key)[_-]/i.test(value)) return;
  if (
    /^(?:req[_-][A-Za-z0-9_-]{1,96}|[a-fA-F0-9]{16,64}|[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12})$/.test(
      value
    )
  )
    return value;
}

export class ImageServiceError extends Error {
  readonly diagnostic: ImageDiagnostic;

  constructor(status: number, headers: Pick<Headers, "get">, body: unknown, token?: string) {
    const error = object(body) && object(body.error) ? body.error : {};
    const code = typeof error.code === "string" && reasons.has(error.code) ? error.code : undefined;
    const type =
      typeof error.type === "string" && (types.has(error.type) || reasons.has(error.type))
        ? error.type
        : undefined;
    const message = summary(status, code, type, error.message);
    const wait = headers.get("retry-after") ?? "";
    super("Image service HTTP " + status + (code ? " (" + code + ")" : "") + ". " + message);
    this.diagnostic = {
      status,
      code,
      type,
      message,
      requestId: requestId(headers.get("x-request-id"), token),
      ...(/^\d{1,8}$/.test(wait) ? { retryAfterSeconds: Number(wait) } : {})
    };
  }
}
