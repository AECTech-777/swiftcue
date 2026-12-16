import { TIME_PACK, type CheckoutProduct } from "@swiftcue/shared";
import Stripe from "stripe";
import type { Accounts, User } from "./accounts";

export interface BillingConfig {
  secretKey: string;
  webhookSecret: string;
  /** Stripe price ids: the Pro subscription, and the pack of extra minutes (a one-time payment, STRIPE_PRICE_CREDITS). */
  pricePro: string;
  priceCredits: string;
  /** Where Stripe sends people back to, e.g. https://api.example.com. */
  publicUrl: string;
  /** Tests point the SDK at a local mock. */
  api?: { host: string; port: number; protocol: "http" | "https" };
}

/**
 * Payments through Stripe: hosted Checkout for the Pro subscription and packs of extra minutes,
 * the customer portal to manage or cancel, and webhooks that change plans and add time.
 * The app never sees card details or Stripe keys.
 */
export class Billing {
  private stripe: Stripe;

  constructor(
    private readonly config: BillingConfig,
    private readonly accounts: Accounts,
  ) {
    this.stripe = new Stripe(config.secretKey, {
      maxNetworkRetries: 1,
      timeout: 20_000,
      telemetry: false,
      ...(config.api ?? {}),
    });
  }

  async checkout(user: User, product: CheckoutProduct): Promise<string> {
    const base = this.config.publicUrl.replace(/\/+$/, "");
    const shared = {
      client_reference_id: user.id,
      ...(user.stripeCustomer ? { customer: user.stripeCustomer } : { customer_email: user.email }),
      success_url: `${base}/billing/done`,
      cancel_url: `${base}/billing/cancelled`,
    };
    const session =
      product === "pro"
        ? await this.stripe.checkout.sessions.create({
            ...shared,
            mode: "subscription",
            line_items: [{ price: this.config.pricePro, quantity: 1 }],
            metadata: { kind: "pro", user: user.id },
          })
        : await this.stripe.checkout.sessions.create({
            ...shared,
            mode: "payment",
            ...(user.stripeCustomer ? {} : { customer_creation: "always" as const }),
            line_items: [{ price: this.config.priceCredits, quantity: 1 }],
            metadata: { kind: "time", seconds: String(TIME_PACK.minutes * 60), user: user.id },
          });
    if (!session.url) throw new Error("Stripe returned no checkout link.");
    return session.url;
  }

  async portal(user: User): Promise<string> {
    if (!user.stripeCustomer) throw new Error("There is no subscription to manage yet.");
    const session = await this.stripe.billingPortal.sessions.create({
      customer: user.stripeCustomer,
      return_url: `${this.config.publicUrl.replace(/\/+$/, "")}/billing/done`,
    });
    return session.url;
  }

  /**
   * Verifies and applies a webhook. Throws on a bad signature.
   * Each event is applied once, even if Stripe delivers it again.
   */
  handleWebhook(payload: string, signature: string): { type: string; applied: boolean } {
    const event = this.stripe.webhooks.constructEvent(payload, signature, this.config.webhookSecret);
    if (!this.accounts.firstTimeEvent(event.id)) return { type: event.type, applied: false };

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.client_reference_id;
        if (!userId || !this.accounts.user(userId)) return { type: event.type, applied: false };
        const customer = typeof session.customer === "string" ? session.customer : (session.customer?.id ?? null);
        if (session.mode === "subscription") {
          this.accounts.setSubscription(userId, customer, "active");
        } else if (session.mode === "payment" && session.metadata?.kind === "time" && session.payment_status === "paid") {
          if (customer) this.accounts.setCustomer(userId, customer);
          this.accounts.addSeconds(userId, Number(session.metadata.seconds) || TIME_PACK.minutes * 60);
        }
        return { type: event.type, applied: true };
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const subscription = event.data.object as Stripe.Subscription;
        const customer = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
        const user = this.accounts.userByCustomer(customer);
        if (!user) return { type: event.type, applied: false };
        this.accounts.setSubscription(user.id, customer, event.type === "customer.subscription.deleted" ? "canceled" : subscription.status);
        return { type: event.type, applied: true };
      }
      default:
        return { type: event.type, applied: false };
    }
  }
}

/** Plain pages Stripe returns people to. They go back to SwiftCue, which refreshes the plan. */
export function billingPage(done: boolean): string {
  const title = done ? "Thank you" : "Payment cancelled";
  const body = done
    ? "Your payment went through. Go back to SwiftCue: your plan and minutes update within a few seconds."
    : "Nothing was charged. You can close this tab and go back to SwiftCue.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SwiftCue · ${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 "Segoe UI",system-ui,sans-serif;background:#f6f7f9;color:#15171c}
@media (prefers-color-scheme:dark){body{background:#0c0d10;color:#eceef2}}main{max-width:420px;padding:24px;text-align:center}h1{font-size:22px;margin:0 0 8px}</style></head>
<body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
}
