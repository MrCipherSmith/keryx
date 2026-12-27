import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useHub } from "../../app/hub-context";
import {
  Button,
  Field,
  Textarea} from "../../components/ui";
import { useDraft } from "../../state/drafts";
import { type WorkAdapter } from "./adapter";
import { useWorkOperation} from "./operation";

import type { PreparedAction } from "./work-types";

export function DecisionForm({
  adapter,
  action,
  onCancel,
  onDone,
}: {
  adapter: WorkAdapter;
  action: PreparedAction;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("work");
  const hub = useHub();
  const [reason, setReason] = useDraft(
    [
      hub.scopeKey,
      hub.projectId,
      adapter.mode,
      action.command,
      JSON.stringify(action.payload),
      "work-reason",
    ].join(":"),
    "",
  );
  const { blocked, run } = useWorkOperation(adapter, onDone);
  const fastStart = action.command === "flow.approve-and-start";
  const needsReason = action.command !== "flow.start" && !fastStart;
  const confirmation = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (fastStart) confirmation.current?.focus();
  }, [fastStart]);
  return (
    <form
      className="work-decision-form"
      ref={confirmation}
      tabIndex={fastStart ? -1 : undefined}
      aria-label={action.title}
      onSubmit={(e) => {
        e.preventDefault();
        if (action.scopeFlowId !== hub.location.flowId) return;
        void run({
          command: action.command,
          expectedVersions: action.expectedVersions,
          payload: {
            ...action.payload,
            ...(action.command === "flow.start"
              ? {}
              : { reason: fastStart ? t("planApprovedReason") : reason.trim() }),
          },
        });
      }}
    >
      <h2>{action.title}</h2>
      <p>{action.help}</p>
      {typeof action.payload.submissionDigest === "string" && (
        <code>{action.payload.submissionDigest}</code>
      )}
      {typeof action.payload.revisionDigest === "string" && (
        <code>{action.payload.revisionDigest}</code>
      )}
      {action.plan && (
        <div>
          <h3>{t("criteria")}</h3>
          <ul>{action.plan.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
          <h3>{t("requiredIntents")}</h3>
          {action.plan.results.map((result, index) => (
            <section key={index}>
              <h4>{result.title}</h4>
              <p>{result.deliverable}</p>
              {result.criteria.length > 0 && <ul>{result.criteria.map((criterion, offset) => <li key={offset}>{criterion}</li>)}</ul>}
            </section>
          ))}
        </div>
      )}
      {needsReason && (
        <Field label={t("reason")}>
          <Textarea
            autoFocus
            value={reason}
            maxLength={4000}
            required
            disabled={blocked}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      )}
      <div className="work-actions">
        <Button
          type="submit"
          disabled={
            blocked ||
            (needsReason && !reason.trim())
          }
        >
          {t(fastStart ? "approveAndStart" : "confirm")}
        </Button>
        <Button variant="secondary" disabled={blocked} onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
