import { useSyncExternalStore } from "react";
import type { AgentSnapshot, CheckView, DeviceAgentBridge } from "../shared/types.ts";
import type { SnapshotStore } from "./bridge.ts";

/**
 * The agent's window: sign in, the browser step while enrolment waits, and the device's checks
 * with a fix for each failing one. Every action goes to main through the bridge; what is pending
 * (a check-in, a sign-in) comes back in the snapshot, so the window keeps no state of its own.
 */

const HEADLINES: Readonly<Record<AgentSnapshot["status"], string>> = {
  pass: "This device passes its checks",
  fail: "This device needs a fix",
  unknown: "Some checks could not be read",
  signed_out: "Connect this device",
};

function formatTime(iso: string | null) {
  if (!iso) return "Not yet";

  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function CheckRow({ check, bridge }: { check: CheckView; bridge: DeviceAgentBridge }) {
  return (
    <li className="check" data-status={check.status}>
      <div className="check-line">
        <span className="check-dot" aria-hidden="true" />
        <span className="check-label">{check.label}</span>
        <span className="check-value">{check.value}</span>
      </div>
      <p className="check-sentence">{check.fix?.sentence ?? check.sentence}</p>
      {check.fix ? (
        <button type="button" className="button" onClick={() => void bridge.openFix(check.type)}>
          {check.fix.label}
        </button>
      ) : null}
    </li>
  );
}

function SignIn({ snapshot, bridge }: { snapshot: AgentSnapshot; bridge: DeviceAgentBridge }) {
  const waiting = snapshot.screen === "browser";

  return (
    <section className="panel">
      <h1 className="title">{HEADLINES.signed_out}</h1>
      <p className="text">
        {waiting
          ? "Finish signing in in your browser. This window updates when you are done."
          : "Sign in with your Comp AI account to report this device's security checks to your workspace."}
      </p>
      {snapshot.signInMessage ? (
        <p className="text error" role="alert">
          {snapshot.signInMessage}
        </p>
      ) : null}
      {waiting ? (
        <button type="button" className="button" onClick={() => void bridge.cancelSignIn()}>
          Cancel
        </button>
      ) : (
        <button type="button" className="button primary" onClick={() => void bridge.signIn()}>
          Sign in
        </button>
      )}
    </section>
  );
}

function Status({ snapshot, bridge }: { snapshot: AgentSnapshot; bridge: DeviceAgentBridge }) {
  return (
    <section className="panel">
      <p className="eyebrow">
        {snapshot.workspaceName} · {snapshot.personName}
      </p>
      <h1 className="title" data-status={snapshot.status}>
        {HEADLINES[snapshot.status]}
      </h1>
      <ul className="checks">
        {snapshot.checks.map((check) => (
          <CheckRow key={check.type} check={check} bridge={bridge} />
        ))}
      </ul>
      <footer className="footer">
        <span className="meta">
          Checked {formatTime(snapshot.lastCheckedAt)}
          {snapshot.checkIn && !snapshot.checkIn.delivered ? " · not delivered yet" : ""}
        </span>
        <button
          type="button"
          className="button"
          aria-busy={snapshot.isChecking}
          disabled={snapshot.isChecking}
          onClick={() => void bridge.runChecksNow()}
        >
          Check now
        </button>
      </footer>
      <p className="meta">Version {snapshot.agentVersion}</p>
    </section>
  );
}

export function App({ bridge, store }: { bridge: DeviceAgentBridge; store: SnapshotStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.get);

  return (
    <main className="shell">
      {snapshot.screen === "status" ? (
        <Status snapshot={snapshot} bridge={bridge} />
      ) : (
        <SignIn snapshot={snapshot} bridge={bridge} />
      )}
    </main>
  );
}
