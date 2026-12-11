import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldQuestion, X } from "lucide-react";
import { Button } from "../components/ui";

/** Keys under `dataAccess.statements`, in reading order; a later phase appends its own.
 * src/hub/data-access-statement.test.ts pins the roles, the shared identities, that an agent credential and a bare
 * token get no session read, and the four synced* sentences (private and project-visible reads, plain-text storage);
 * the other sentences were checked by reading the Hub code and have no test. */
export const dataAccessStatements = ["stored", "queued", "readers", "shells", "shared", "machines", "agents", "host", "syncedStored", "syncedPrivate", "syncedProject", "syncedHost", "notifications"] as const;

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
    // Escape closes the panel wherever the focus is, also after a click on text moved it to the page.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    // Focus that arrives outside the panel closes it, also when it came from the page and not from inside the panel.
    const closeOnFocusElsewhere = (event: FocusEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("focusin", closeOnFocusElsewhere);
    return () => {
      document.removeEventListener("focusin", closeOnFocusElsewhere);
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className="data-access"
      onBlur={(event) => {
        // Focus that moves to another control closes the panel and stays where the person put it.
        if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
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
