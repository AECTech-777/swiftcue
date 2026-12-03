// A stand-in for the parts of Stripe's API the server calls: Checkout sessions and
// customer-portal sessions. Requests are form-encoded, as the official SDK sends them.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface StripeCall {
  path: string;
  auth: string;
  /** The form body, flattened: { "line_items[0][price]": "price_pro", ... } */
  form: Record<string, string>;
}

export async function startMockStripe() {
  const calls: StripeCall[] = [];
  let n = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
    calls.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), form });
    const send = (status: number, body: object) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
      n += 1;
      return send(200, { id: `cs_test_${n}`, object: "checkout.session", mode: form.mode, url: `https://checkout.stripe.test/c/pay/cs_test_${n}` });
    }
    if (req.method === "POST" && req.url === "/v1/billing_portal/sessions") {
      return send(200, { id: "bps_test_1", object: "billing_portal.session", url: "https://billing.stripe.test/p/session/bps_test_1" });
    }
    send(404, { error: { type: "invalid_request_error", message: `No mock for ${req.method} ${req.url}` } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    api: { host: "127.0.0.1", port: (server.address() as AddressInfo).port, protocol: "http" as const },
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
