import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldQuestion, X } from "lucide-react";
import { Button } from "../components/ui";

/** Keys under `dataAccess.statements`, in reading order; a later phase appends its own. */
export const dataAccessStatements = ["stored", "readers", "shared", "operator"] as const;

export function DataAccessStatement() {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const panelId = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    heading.current?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);
  return (
    <div
      ref={root}
      className="data-access"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <Button
        ref={trigger}
        variant="secondary"
        aria-label={t("dataAccess.open")}
        title={t("dataAccess.open")}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <ShieldQuestion size={16} aria-hidden="true" />
      </Button>
      {open ? (
        <section
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          className="data-access-panel"
        >
          <header>
            <h2 id={titleId} ref={heading} tabIndex={-1}>
              {t("dataAccess.title")}
            </h2>
            <Button
              variant="ghost"
              aria-label={t("dataAccess.close")}
              onClick={close}
            >
              <X size={16} aria-hidden="true" />
            </Button>
          </header>
          <p>{t("dataAccess.lead")}</p>
          <ul>
            {dataAccessStatements.map((key) => (
              <li key={key}>{t("dataAccess.statements." + key)}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
