import { useCallback, useEffect, useRef, useState } from "react";
import "../tokens.css";
import "./customers.css";

type Customer = { id: string; name: string; email: string; spent: number; status: "active" | "blocked" };
type Api = { list(): Promise<Customer[]>; block(id: string): Promise<void>; unblock(id: string): Promise<void> };
type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; items: Customer[] };

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });
const STATUS_LABEL: Record<Customer["status"], string> = { active: "Active", blocked: "Blocked" };

export function CustomersTable({ api }: { api: Api }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const timer = useRef<number>();

  const fetchList = useCallback(() => {
    setLoad({ state: "loading" });
    api.list().then(
      (items) => setLoad({ state: "ready", items }),
      () => setLoad({ state: "error", message: "We could not load customers. Check your connection and try again." }),
    );
  }, [api]);

  useEffect(fetchList, [fetchList]);

  function announce(text: string, undo?: () => void) {
    setNotice({ text, undo });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(null), 8000);
  }

  async function setBlocked(customer: Customer, blocked: boolean) {
    try {
      await (blocked ? api.block(customer.id) : api.unblock(customer.id));
      fetchList();
      announce(
        `${customer.name} ${blocked ? "blocked" : "unblocked"}`,
        blocked ? () => setBlocked(customer, false) : undefined,
      );
    } catch {
      announce(`Could not update ${customer.name}. Try again.`);
    }
  }

  return (
    <section aria-labelledby="customers-title">
      <h2 id="customers-title">Customers</h2>
      <div role="status" aria-live="polite" className="notice">
        {notice && (
          <>
            {notice.text}
            {notice.undo && (
              <button type="button" className="link-btn focus-ring" onClick={notice.undo}>
                Undo
              </button>
            )}
          </>
        )}
      </div>

      {load.state === "loading" && (
        <div className="skeleton" aria-busy="true" aria-label="Loading customers">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      )}

      {load.state === "error" && (
        <div className="error-box" role="alert">
          <p>{load.message}</p>
          <button type="button" className="btn-secondary focus-ring" onClick={fetchList}>
            Retry
          </button>
        </div>
      )}

      {load.state === "ready" && load.items.length === 0 && (
        <p className="empty">No customers yet. Customers appear here after their first order.</p>
      )}

      {load.state === "ready" && load.items.length > 0 && (
        <table className="customers">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col" className="num">
                Spent
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {load.items.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>{c.email}</td>
                <td className="num">{money.format(c.spent)}</td>
                <td>
                  <span className={`badge ${c.status}`}>{STATUS_LABEL[c.status]}</span>
                </td>
                <td>
                  <button
                    type="button"
                    className="btn-secondary focus-ring"
                    aria-label={`${c.status === "active" ? "Block" : "Unblock"} ${c.name}`}
                    onClick={() => setBlocked(c, c.status === "active")}
                  >
                    {c.status === "active" ? "Block" : "Unblock"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
