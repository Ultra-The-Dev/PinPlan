"use client";
// Accept and sign, shared by the quote link (/d) and the proposal link (/p): how the client will pay (information only,
// nothing is charged) and the change-order disclaimer they read right above their signature. Client-facing: English.
import { CLIENT_PAY_METHODS, clientPayLabel, type ClientPayMethod } from "@/lib/clientApproval";

export function PayMethodPicker({ value, onChange }: { value: ClientPayMethod | null; onChange: (m: ClientPayMethod) => void }) {
  return (
    <fieldset className="cp-field">
      <legend className="cp-label">How will you pay?</legend>
      <p className="cp-hint mt-0">Just let us know. No payment is taken here.</p>
      <div className="cp-paygrid" role="radiogroup">
        {CLIENT_PAY_METHODS.map((m) => (
          <label key={m.id} className="cp-paychoice" data-on={value === m.id}>
            <input type="radio" name="cp-pay" value={m.id} checked={value === m.id} onChange={() => onChange(m.id)} />
            <span>
              <strong>{m.label}</strong>
              <small>{m.hint}</small>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ChangeTerms({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="cp-disclaimer" role="note">
      <strong>Changes to the work</strong>
      {text}
    </div>
  );
}

/** After approving: what the client told us, for their records. */
export function PaidByNote({ method }: { method: string | null | undefined }) {
  const label = clientPayLabel(method);
  if (!label || method === "unsure") return null;
  return <> You told us you&rsquo;ll pay by {label}.</>;
}
