import { useState } from "react";
import "../tokens.css";
import "./signup.css";

type Fields = { email: string; password: string; company: string; phone: string };

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function SignupForm({ onCreate }: { onCreate: (f: Fields, marketing: boolean) => Promise<void> }) {
  const [fields, setFields] = useState<Fields>({ email: "", password: "", company: "", phone: "" });
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const [marketing, setMarketing] = useState(true);
  const [formError, setFormError] = useState("");

  const valid = EMAIL.test(fields.email) && fields.password.length >= 12 && fields.company.length > 0;

  function update(name: keyof Fields, value: string) {
    setFields({ ...fields, [name]: value });
    // validate on every keystroke
    if (name === "email" && !EMAIL.test(value)) setErrors({ ...errors, email: "Invalid email" });
    else if (name === "password" && value.length < 12) setErrors({ ...errors, password: "Too short" });
    else setErrors({ ...errors, [name]: undefined });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await onCreate(fields, marketing);
    } catch {
      setFields({ email: "", password: "", company: "", phone: "" });
      setFormError("Invalid input. Please try again.");
    }
  }

  return (
    <form className="signup" onSubmit={submit}>
      <h2>Create your staff account</h2>
      {formError && <div className="banner-error">{formError}</div>}

      <input className="field" placeholder="Email" value={fields.email} onChange={(e) => update("email", e.target.value)} />
      {errors.email && <span className="err">{errors.email}</span>}

      <input
        className="field"
        type="password"
        placeholder="Password"
        value={fields.password}
        onPaste={(e) => e.preventDefault()}
        onChange={(e) => update("password", e.target.value)}
      />
      {errors.password && <span className="err">{errors.password}</span>}

      <input className="field" placeholder="Company" value={fields.company} onChange={(e) => update("company", e.target.value)} />
      <input className="field" placeholder="Phone" value={fields.phone} onChange={(e) => update("phone", e.target.value)} />

      <label className="check">
        <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
        Send me product news and partner offers
      </label>

      <button className="btn-primary" type="submit" disabled={!valid}>
        Submit
      </button>
      <a className="decline" href="/pricing">
        No thanks, I prefer paying more
      </a>
    </form>
  );
}
