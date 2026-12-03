import { CREDIT_PACK, PLANS, type Allowance } from "@swiftcue/shared";
import { useState, type FormEvent } from "react";
import type { Account } from "../account/useAccount";
import { usePlatform, type UpdateStatus } from "../platform";
import { AlertIcon, CheckIcon, DownloadIcon, ResetIcon, ShieldIcon, UserIcon } from "../ui/icons";
import { Segmented, Switch } from "../ui/Switch";
import type { AppSettings } from "./model";

/** Sign-in, plan, usage and payments for the SwiftCue server (cloud mode). */
export function AccountSettings({ account }: { account: Account }) {
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  if (!account.server) {
    return (
      <section className="card" aria-label="Account">
        <header className="card-head">
          <UserIcon />
          Account
        </header>
        <div className="setting-row">
          <div className="label">
            <strong>SwiftCue server</strong>
            <span>{account.error || "Checking the server…"}</span>
          </div>
          <div className="control">
            <button type="button" className="btn" onClick={() => void account.refresh()}>
              <ResetIcon />
              Check again
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!account.server.accounts) {
    return (
      <section className="card" aria-label="Account">
        <header className="card-head">
          <UserIcon />
          Account
        </header>
        <div className="setting-row">
          <div className="label">
            <strong>No account needed</strong>
            <span>This server doesn't use accounts, so cloud features work without signing in.</span>
          </div>
        </div>
      </section>
    );
  }

  if (!account.signedIn || !account.info) {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      void account.signIn(mode, email, password).then(() => setPassword(""));
    };
    return (
      <section className="card" aria-label="Account">
        <header className="card-head">
          <UserIcon />
          Account
          <span className="spacer" />
          <Segmented
            label="Sign in or create an account"
            value={mode}
            onChange={setMode}
            options={[
              { value: "signIn", label: "Sign in" },
              { value: "signUp", label: "Create account" },
            ]}
          />
        </header>
        <form className="card-body account-form" onSubmit={submit} data-testid="account-form">
          <p className="muted" style={{ margin: 0 }}>
            {mode === "signIn"
              ? "This server needs a SwiftCue account for cloud transcription and AI."
              : `Free includes ${PLANS.free.monthly.answer} AI answers, ${PLANS.free.monthly.solve} screen solves and ${PLANS.free.monthly.sttSeconds / 60} minutes of cloud transcription a month.`}
          </p>
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} aria-label="Email" />
          </label>
          <label className="field">
            <span>Password {mode === "signUp" ? "(8 characters or more)" : ""}</span>
            <input
              type="password"
              autoComplete={mode === "signIn" ? "current-password" : "new-password"}
              required
              minLength={mode === "signUp" ? 8 : undefined}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-label="Password"
            />
          </label>
          {account.error ? (
            <p className="notice error" data-testid="account-error">
              <AlertIcon />
              {account.error}
            </p>
          ) : null}
          <div className="row-actions" style={{ marginTop: 0 }}>
            <button type="submit" className="btn primary" disabled={account.busy} data-testid="account-submit">
              {account.busy ? "Please wait…" : mode === "signIn" ? "Sign in" : "Create account"}
            </button>
          </div>
        </form>
      </section>
    );
  }

  const info = account.info;
  const plan = PLANS[info.plan];
  return (
    <section className="card" aria-label="Account" data-testid="account-card">
      <header className="card-head">
        <UserIcon />
        Account
        <span className={info.plan === "pro" ? "tag accent" : "tag"} data-testid="account-plan">
          {plan.label}
        </span>
        <span className="spacer" />
        <button type="button" className="btn sm ghost" onClick={() => void account.refresh()} title="Refresh plan and usage">
          <ResetIcon />
          Refresh
        </button>
      </header>
      <div className="setting-row">
        <div className="label">
          <strong data-testid="account-email">{info.email}</strong>
          <span>
            {info.plan === "pro"
              ? `Pro · ${plan.price}${info.subscriptionStatus && info.subscriptionStatus !== "active" ? ` · ${info.subscriptionStatus.replace("_", " ")}` : ""}`
              : "Free plan"}
            {info.credits ? ` · ${info.credits} credits` : ""}
          </span>
        </div>
        <div className="control">
          <button type="button" className="btn" onClick={() => void account.signOut()} disabled={account.busy}>
            Sign out
          </button>
        </div>
      </div>
      <div className="usage" data-testid="account-usage">
        <Usage label="AI answers" used={info.used.answer} allowance={info.allowance.answer} />
        <Usage label="Screen solves" used={info.used.solve} allowance={info.allowance.solve} />
        <Usage label="Cloud transcription" used={Math.round(info.used.sttSeconds / 60)} allowance={info.allowance.sttSeconds / 60} unit="min" />
        <p className="faint">
          Usage for {new Date(`${info.period}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" })}. Credits cover use beyond the plan: 1 per answer, 5 per solve, 1 per minute.
        </p>
      </div>
      {info.billing ? (
        <div className="setting-row">
          <div className="label">
            <strong>{info.plan === "pro" ? "Billing" : "Upgrade"}</strong>
            <span>
              {info.plan === "pro"
                ? "Change your card, see invoices, or cancel on Stripe's secure page."
                : `Pro: ${PLANS.pro.monthly.answer.toLocaleString()} answers, ${PLANS.pro.monthly.solve} solves and ${PLANS.pro.monthly.sttSeconds / 3600} hours of transcription a month for ${PLANS.pro.price}. Or ${CREDIT_PACK.credits} credits for ${CREDIT_PACK.price}.`}{" "}
              Payment opens in your browser.
            </span>
          </div>
          <div className="control">
            {info.plan === "pro" ? (
              <button type="button" className="btn" onClick={() => void account.portal()} disabled={account.busy}>
                Manage billing
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => void account.checkout("pro")} disabled={account.busy} data-testid="upgrade">
                Upgrade to Pro
              </button>
            )}
            <button type="button" className="btn" onClick={() => void account.checkout("credits")} disabled={account.busy}>
              Buy {CREDIT_PACK.credits} credits
            </button>
          </div>
        </div>
      ) : null}
      {account.error ? (
        <div className="setting-note">
          <p className="notice error">
            <AlertIcon />
            {account.error}
          </p>
        </div>
      ) : null}
    </section>
  );
}

function Usage({ label, used, allowance, unit = "" }: { label: string; used: number; allowance: Allowance[keyof Allowance]; unit?: string }) {
  const share = allowance > 0 ? Math.min(1, used / allowance) : 1;
  return (
    <div className="usage-row">
      <span>{label}</span>
      <span className="progress">
        <i style={{ width: `${Math.round(share * 100)}%` }} className={share >= 1 ? "full" : share > 0.8 ? "high" : ""} />
      </span>
      <span className="faint">
        {used.toLocaleString()} / {allowance.toLocaleString()} {unit}
      </span>
    </div>
  );
}

/** Version, updates and crash reports. */
export function AboutSettings({
  settings,
  onChange,
  update,
}: {
  settings: AppSettings;
  onChange: (partial: Partial<AppSettings>) => void;
  update: UpdateStatus | null;
}) {
  const platform = usePlatform();
  const updates = platform.updates;
  const text = !updates
    ? "The web app updates when its site is redeployed."
    : !update || update.state === "idle"
      ? "SwiftCue checks for updates when it starts and every few hours."
      : update.state === "checking"
        ? "Checking for updates…"
        : update.state === "none"
          ? "You have the latest version."
          : update.state === "available" || update.state === "downloading"
            ? `Downloading ${update.version ?? "the update"}${update.progress !== null ? ` (${Math.round(update.progress * 100)}%)` : ""}…`
            : update.state === "ready"
              ? `Version ${update.version} is ready. Restart SwiftCue to install it.`
              : update.detail;

  return (
    <section className="card" aria-label="About">
      <header className="card-head">
        <ShieldIcon />
        About and diagnostics
      </header>
      <div className="setting-row">
        <div className="label">
          <strong>SwiftCue {platform.version}</strong>
          <span data-testid="update-status">{text}</span>
        </div>
        {updates ? (
          <div className="control">
            {update?.state === "ready" ? (
              <button type="button" className="btn primary" onClick={() => updates.install()}>
                <DownloadIcon />
                Restart and install
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => void updates.check()}
                disabled={update?.state === "checking" || update?.state === "downloading" || update?.state === "unsupported"}
              >
                {update?.state === "none" ? <CheckIcon /> : <ResetIcon />}
                Check for updates
              </button>
            )}
          </div>
        ) : null}
      </div>
      <div className="setting-row">
        <div className="label">
          <strong>Send crash reports</strong>
          <span>
            When SwiftCue crashes or hits an error, send the technical details (the error, the app version and Windows version) to your SwiftCue
            server at {settings.serverUrl}. Never your transcript, stories, documents or answers. Off by default.
          </span>
        </div>
        <div className="control">
          <Switch label="Send crash reports" checked={settings.crashReports} onChange={(crashReports) => onChange({ crashReports })} />
        </div>
      </div>
    </section>
  );
}
