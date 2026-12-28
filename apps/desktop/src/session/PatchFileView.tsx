import type { Ref } from "react";
import { Icon } from "../components/Icon";
import type { PatchFile } from "./patch";

const CHANGE = { new: "new file", deleted: "deleted" } as const;
const SIGN = { add: "+", del: "−", ctx: " ", hunk: " ", meta: " " } as const;

/** One file of a patch: its name, `+12 −1`, and its lines coloured. The text is the caller's, already display-safe. */
export function PatchFileView({ file, bodyRef, expanded = false, strict = false }: {
  file: PatchFile;
  bodyRef?: Ref<HTMLPreElement>;
  expanded?: boolean;
  strict?: boolean;
}) {
  return (
    <div className={`diff${strict ? " is-strict" : ""}`}>
      <div className="diff-head">
        <Icon name="file" size={13} />
        <span className="mono truncate" title={file.path}>{file.path}</span>
        {file.change === "changed" ? null : <span className="tag">{CHANGE[file.change]}</span>}
        <span className="grow" />
        <span className="diff-stat add">+{file.added}</span>
        <span className="diff-stat del">−{file.removed}</span>
      </div>
      <pre ref={bodyRef} className={`diff-body${expanded ? " is-expanded" : ""}`}>
        {file.lines.map((line, i) => {
          // Only a line inside a hunk carries a sign of its own; anything else is shown exactly as written.
          const signed = line.kind === "add" || line.kind === "del" || (line.kind === "ctx" && line.text.startsWith(" "));
          return (
            <div key={i} className={`diff-line diff-${line.kind === "hunk" || line.kind === "meta" ? "gap" : line.kind}`}>
              <span className="diff-sign" aria-hidden>{SIGN[line.kind]}</span>
              {(signed ? line.text.slice(1) : line.text) || " "}
            </div>
          );
        })}
      </pre>
    </div>
  );
}
