import { useEffect, useRef, useState } from "react";
import "../tokens.css";
import "./orders.css";

type Order = { id: string; customer: string; total: number; status: "paid" | "failed" | "pending" };
type Api = { list(): Promise<Order[]>; remove(id: string): Promise<void>; saveView(): Promise<void> };

const STATUS_COLOR: Record<Order["status"], string> = { paid: "#1b6e20", failed: "#b3261e", pending: "#8a5a00" };

export function OrdersTable({ api }: { api: Api }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState("");
  const timer = useRef<number>();

  useEffect(() => {
    api.list().then(setOrders);
  }, [api]);

  async function remove(id: string) {
    await api.remove(id);
    setOrders((current) => current.filter((o) => o.id !== id));
  }

  async function saveView() {
    try {
      await api.saveView();
      setStatus("View saved");
    } catch {
      setStatus("Could not save the view. Try again.");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus(""), 4000);
  }

  if (orders.length === 0) return <p className="muted">No results</p>;

  return (
    <section>
      <h2>Orders</h2>
      <button className="btn-secondary focus-ring" type="button" onClick={saveView}>
        Save view
      </button>
      <div role="status" aria-live="polite" className="toast">
        {status}
      </div>
      <table className="orders">
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Customer</th>
            <th scope="col">Total</th>
            <th scope="col">Status</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>{o.id}</td>
              <td>{o.customer}</td>
              <td>{o.total.toFixed(2)}</td>
              <td>
                <span className="dot" style={{ background: STATUS_COLOR[o.status] }} />
              </td>
              <td>
                <span className="icon-btn" onClick={() => remove(o.id)}>
                  🗑
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
