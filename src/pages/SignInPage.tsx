import { ArrowLeft, KeyRound, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { call, EngineError } from "../lib/engine";
import type { AuthReply } from "../lib/types";
import { openFolder } from "../lib/native";
import { useApp } from "../store/app";
import logo from "../assets/logo.svg";

export function SignInPage() {
  const auth = useApp((s) => s.auth);
  const demo = useApp((s) => s.hello?.demo);
  const savedId = useApp((s) => s.account.appleId);
  const signedIn = useApp((s) => s.signedIn);
  const version = useApp((s) => s.hello?.version);
  const [step, setStep] = useState<"creds" | "code">(auth === "needs2fa" ? "code" : "creds");
  const [appleId, setAppleId] = useState(savedId ?? "");
  const [password, setPassword] = useState("");
  const [delivery, setDelivery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appleId.trim() || !password) {
      setError({ text: !appleId.trim() ? "Enter your Apple Account email or phone number." : "Enter your password." });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await call<AuthReply>("auth.signIn", { appleId: appleId.trim(), password });
      setPassword("");
      if (r.status === "needs2fa") {
        setDelivery(r.delivery ?? "");
        setStep("code");
      } else signedIn(r);
    } catch (err) {
      setError(problem(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <motion.div className="signin-card panel" layout initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 260, damping: 26 }}>
        <motion.img src={logo} alt="" className="signin-logo" initial={{ rotate: -14, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 220, damping: 14, delay: 0.1 }} />
        <AnimatePresence mode="wait" initial={false}>
          {step === "creds" ? (
            <motion.form key="creds" onSubmit={submit} className="stack" initial={{ opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }}>
              <div>
                <h1 className="page-title" style={{ fontSize: 30 }}>Sign in to iCloud</h1>
                <p className="muted" style={{ marginTop: 8 }}>
                  Use your Apple Account. Astryx downloads your photos, files, contacts and calendars to this PC in original quality.
                </p>
              </div>
              <div className="field">
                <label className="label" htmlFor="apple-id">Apple Account</label>
                <input id="apple-id" className="input" autoComplete="username" value={appleId} autoFocus
                  onChange={(e) => setAppleId(e.target.value)} placeholder="name@icloud.com" spellCheck={false} />
              </div>
              <div className="field">
                <label className="label" htmlFor="password">Password</label>
                <input id="password" className="input" type="password" autoComplete="current-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} />
              </div>
              <AnimatePresence>{error && <ErrorLine problem={error} />}</AnimatePresence>
              <button className="btn btn-primary btn-lg" type="submit" disabled={busy}>
                {busy ? <Loader2 className="spin" aria-hidden /> : <KeyRound aria-hidden />}
                {busy ? "Signing in…" : "Sign in"}
              </button>
              <div className="privacy-note">
                <ShieldCheck aria-hidden />
                <span>Your password goes straight to Apple and is never saved. Astryx keeps only the sign-in session, on this PC.</span>
              </div>
              {demo && (
                <div className="note-banner info small">
                  <Smartphone aria-hidden />
                  <span>Demo account: any email and password work. The code is 123456.</span>
                </div>
              )}
            </motion.form>
          ) : (
            <CodeStep key="code" delivery={delivery} demo={!!demo} onBack={() => { setStep("creds"); setError(null); }} />
          )}
        </AnimatePresence>
      </motion.div>
      {version && <div className="signin-version faint small num">Astryx {version}</div>}
    </div>
  );
}

type Problem = { text: string; code?: string } | null;
const problem = (err: unknown): Problem => ({ text: (err as EngineError).message, code: (err as EngineError).code });

function ErrorLine({ problem }: { problem: NonNullable<Problem> }) {
  const dataDir = useApp((s) => s.hello?.dataDir);
  return (
    <motion.div className="error-line" role="alert" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto", x: [0, -6, 6, -3, 0] }}
      exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.35 }}>
      {problem.text}
      {problem.code === "unexpected" && dataDir && (
        <button type="button" className="link-btn" onClick={() => openFolder(`${dataDir}\\logs`)}>Open the log folder</button>
      )}
    </motion.div>
  );
}

function CodeStep({ delivery, demo, onBack }: { delivery: string; demo: boolean; onBack: () => void }) {
  const signedIn = useApp((s) => s.signedIn);
  const [digits, setDigits] = useState(["", "", "", "", "", ""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem>(null);
  const [resent, setResent] = useState(false);
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => { refs.current[0]?.focus(); }, []);

  const verify = async (code: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await call<AuthReply>("auth.verify2fa", { code });
      signedIn(r);
    } catch (err) {
      setError(problem(err));
      setDigits(["", "", "", "", "", ""]);
      refs.current[0]?.focus();
    } finally {
      setBusy(false);
    }
  };

  const setAt = (i: number, v: string) => {
    const clean = v.replace(/\D/g, "");
    if (clean.length > 1) {
      const next = clean.slice(0, 6).split("");
      while (next.length < 6) next.push("");
      setDigits(next);
      const filled = next.join("");
      if (filled.length === 6) void verify(filled);
      else refs.current[filled.length]?.focus();
      return;
    }
    const next = [...digits];
    next[i] = clean;
    setDigits(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
    if (next.every((d) => d)) void verify(next.join(""));
  };

  const where = delivery === "sms" ? "by text message to your trusted phone number" : delivery === "security_key"
    ? "with your security key" : "on your iPhone, iPad or Mac";

  return (
    <motion.div className="stack" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }}>
      <div>
        <h1 className="page-title" style={{ fontSize: 30 }}>Enter the code</h1>
        <p className="muted" style={{ marginTop: 8 }}>Apple sent a 6-digit code {where}. Allow the sign-in there, then type the code here.</p>
      </div>
      <div className="code-boxes" role="group" aria-label="Verification code">
        {digits.map((d, i) => (
          <motion.input
            key={i} ref={(el) => { refs.current[i] = el; }} className="input code-box num" inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"}
            aria-label={`Digit ${i + 1}`} value={d} maxLength={6} disabled={busy}
            onChange={(e) => setAt(i, e.target.value)}
            onKeyDown={(e) => { if (e.key === "Backspace" && !digits[i] && i > 0) refs.current[i - 1]?.focus(); }}
            animate={d ? { scale: [1, 1.08, 1] } : {}} transition={{ duration: 0.2 }}
          />
        ))}
      </div>
      <AnimatePresence>{error && <ErrorLine problem={error} />}</AnimatePresence>
      {busy && <div className="row muted small"><Loader2 className="spin" size={16} aria-hidden /> Checking the code…</div>}
      <div className="row" style={{ justifyContent: "space-between" }}>
        <button className="btn btn-quiet" type="button" onClick={onBack}><ArrowLeft aria-hidden /> Use a different account</button>
        <button className="btn btn-quiet" type="button" disabled={resent} onClick={async () => {
          try { await call("auth.resend2fa"); setResent(true); } catch (err) { setError(problem(err)); }
        }}>{resent ? "New code sent" : "Send a new code"}</button>
      </div>
      {demo && <div className="faint small">Demo code: 123456</div>}
    </motion.div>
  );
}
