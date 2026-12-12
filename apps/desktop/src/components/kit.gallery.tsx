// Every piece of the UI kit on one page, in every state it has. Not part of the app: `bun run dev:kit`
// renders it with the real stylesheets (dev/kit.ts), so a change to a kit component or to a token is
// looked at here, in both themes, before it is looked for across forty screens.
//
// A component belongs here when it is in DESIGN.md. Dialog is drawn, by the real component inside a frame
// (`.kit-stage` in dev/kit.tsx) that makes its fixed overlay fill the frame instead of the page; the page is
// static markup, so no effect runs and the dialog has no focus trap or Esc layer here. The other overlays that
// need a live document (Sheet, Menu, Toasts) are listed there and not drawn here.

import type { ReactNode } from "react";
import { Button, IconButton } from "./Button";
import { Icon } from "./Icon";
import { RoundButton } from "./RoundButton";
import { Badge, Banner, type Tone } from "./Status";
import { Tabs, type TabItem } from "./Tabs";
import { Dialog, EmptyState, Kbd, Spinner } from "./ui";

const TONES: Tone[] = ["neutral", "info", "ok", "warn", "danger"];
const SURFACES = ["bg-canvas", "bg-surface", "bg-sunken", "bg-selected", "accent", "accent-soft", "danger", "danger-soft", "warn", "warn-soft", "ok", "ok-soft", "info", "info-soft"];
const TEXTS = ["fg", "fg-muted", "fg-subtle", "accent-text", "danger", "warn", "ok", "info"];
const SPACES = ["sp-1", "sp-2", "sp-3", "sp-4", "sp-5", "sp-6", "sp-7"];
const RADII = ["r-sm", "r-md", "r-lg", "r-xl", "r-pill"];
const SIZES = ["fs-xs", "fs-sm", "fs-md", "fs-lg", "fs-xl"];

const noop = () => {};
const SECTIONS: TabItem[] = [
  { id: "overview", label: "Overview" },
  { id: "tasks", label: "Tasks" },
  { id: "journal", label: "Journal" },
];
const WITH_ICONS: TabItem[] = [
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "files", label: "Files", icon: "folder" },
  { id: "terminal", label: "Terminal", icon: "terminal" },
];
const WITH_COUNTS: TabItem[] = [
  { id: "running", label: "Running", count: 3, countLabel: "running" },
  { id: "queued", label: "Queued", count: 0, countLabel: "queued" },
  { id: "done", label: "Done", count: 12 },
];
const WITH_DISABLED: TabItem[] = [
  { id: "plan", label: "Plan" },
  { id: "diff", label: "Diff", disabled: true },
  { id: "results", label: "Results" },
];
const MORE_THAN_FIT: TabItem[] = ["Overview", "Tasks", "Journal", "Plan", "Context", "Acceptance", "Results", "History"].map((label) => ({ id: label.toLowerCase(), label }));
/** Fills the body of the full dialog, so the frame shows how far the body reaches. */
const FILL = { boxSizing: "border-box", height: "100%", display: "grid", placeItems: "center", color: "var(--fg-muted)", background: "var(--bg-sunken)", border: "1px solid var(--border)", borderRadius: "var(--r-md)" } as const;

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="kit-section">
      <h2>{title}</h2>
      {note ? <p className="kit-note">{note}</p> : null}
      {children}
    </section>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="kit-row">
    <span className="kit-label">{label}</span>
    <div className="kit-items">{children}</div>
  </div>
);

/** A frame for one dialog: its fixed overlay fills the frame (`.kit-stage`), not the page. */
const Stage = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="kit-stack">
    <span className="kit-label">{label}</span>
    <div className="kit-stage">{children}</div>
  </div>
);

export function KitGallery() {
  return (
    <main className="kit">
      <h1>Keryx Desktop UI kit</h1>

      <Section title="Colour" note="Every colour in a stylesheet is one of these tokens (styles/tokens.css); a theme or a palette changes their values, never their names.">
        <Row label="surfaces">
          {SURFACES.map((t) => <span key={t} className="kit-swatch" style={{ background: `var(--${t})` }} title={`--${t}`}><i>{t}</i></span>)}
        </Row>
        <Row label="text">
          {TEXTS.map((t) => <span key={t} className="kit-text" style={{ color: `var(--${t})` }}>{t}</span>)}
        </Row>
      </Section>

      <Section title="Space, radius, type" note="Gaps and paddings step through --sp-1…7, corners through --r-sm…pill, text through --fs-xs…xl (which follow the text-size setting).">
        <Row label="space">
          {SPACES.map((t) => <span key={t} className="kit-space"><b style={{ width: `var(--${t})` }} /><i>{t}</i></span>)}
        </Row>
        <Row label="radius">
          {RADII.map((t) => <span key={t} className="kit-radius" style={{ borderRadius: `var(--${t})` }}><i>{t}</i></span>)}
        </Row>
        <Row label="type">
          {SIZES.map((t) => <span key={t} style={{ fontSize: `var(--${t})` }}>{t}</span>)}
        </Row>
      </Section>

      <Section title="Button" note="A labelled action. One primary per surface; danger only for what destroys; ghost where chrome would be noise.">
        {(["md", "sm", "lg"] as const).map((size) => (
          <Row key={size} label={size}>
            <Button size={size}>Default</Button>
            <Button size={size} variant="primary">Primary</Button>
            <Button size={size} variant="danger">Danger</Button>
            <Button size={size} variant="ghost">Ghost</Button>
            <Button size={size} variant="primary"><Icon name="check" size={14} />With icon</Button>
            <Button size={size} disabled>Disabled</Button>
            <Button size={size} variant="primary" disabled>Disabled</Button>
          </Row>
        ))}
      </Section>

      <Section title="IconButton" note="An icon alone, with a required accessible name. 28px, or 22px inside dense rows.">
        <Row label="md">
          <IconButton label="Close"><Icon name="x" size={16} /></IconButton>
          <IconButton label="Refresh"><Icon name="refresh" size={16} /></IconButton>
          <IconButton label="More"><Icon name="more" size={16} /></IconButton>
          <IconButton label="Disabled" disabled><Icon name="trash" size={16} /></IconButton>
        </Row>
        <Row label="sm">
          <IconButton size="sm" label="Close"><Icon name="x" size={12} /></IconButton>
          <IconButton size="sm" label="Copy"><Icon name="copy" size={12} /></IconButton>
          <IconButton size="sm" label="Disabled" disabled><Icon name="pencil" size={12} /></IconButton>
        </Row>
      </Section>

      <Section title="RoundButton" note="The round icon button: one 30px circle. Its tone says what pressing it does; a toggle that is on is announced as pressed.">
        <Row label="plain">
          <RoundButton glyph="mic" label="Off" pressed={false} />
          <RoundButton glyph="speaker" label="On" pressed={true} />
          <RoundButton glyph="mic" label="Disabled" disabled />
        </Row>
        <Row label="outline">
          <RoundButton tone="outline" glyph="plus" label="Closed" />
          <RoundButton tone="outline" glyph="plus" label="Open" aria-expanded={true} />
        </Row>
        <Row label="accent">
          <RoundButton tone="accent" glyph="arrowUp" label="Send" />
          <RoundButton tone="accent" glyph="arrowUp" label="Disabled" disabled />
        </Row>
        <Row label="inverse">
          <RoundButton tone="inverse" glyph="stop" label="Stop" />
        </Row>
        <Row label="danger">
          <RoundButton tone="danger" glyph="busy" label="Preparing" pressed={true} />
          <RoundButton tone="danger" glyph="stop" label="Recording" pressed={true} />
        </Row>
      </Section>

      <Section title="Tabs" note="A row of views of the same thing, one shown. The chosen tab is aria-selected and the one the Tab key lands on; a value that matches no tab is the same as null, none chosen, and Tab then lands on the first enabled tab. The arrow keys, Home and End move between the enabled tabs. A tab takes an icon or a count: with a countLabel a screen reader hears “3 running”, not a bare 3. idBase, unique in the document, and tabPanelProps tie each tab to its panel. The row never wraps; tabs that do not fit scroll sideways and the chosen one stays in view. This page is static markup, so the keyboard and the scrolling are not live here: Tabs.dom.test.tsx shows them.">
        <Row label="first">
          <Tabs label="First tab chosen" tabs={SECTIONS} value="overview" onChange={noop} />
        </Row>
        <Row label="middle">
          <Tabs label="Middle tab chosen" tabs={SECTIONS} value="tasks" onChange={noop} />
        </Row>
        <Row label="last">
          <Tabs label="Last tab chosen" tabs={SECTIONS} value="journal" onChange={noop} />
        </Row>
        <Row label="icon">
          <Tabs label="Tabs with an icon" tabs={WITH_ICONS} value="files" onChange={noop} />
        </Row>
        <Row label="counts">
          <Tabs label="Tabs with a count" tabs={WITH_COUNTS} value="running" onChange={noop} />
        </Row>
        <Row label="disabled">
          <Tabs label="Tabs with one disabled" tabs={WITH_DISABLED} value="plan" onChange={noop} />
        </Row>
        <Row label="none">
          <Tabs label="No tab chosen" tabs={SECTIONS} value={null} onChange={noop} />
        </Row>
        <Row label="chosen off">
          <Tabs label="Tabs with the chosen tab disabled" tabs={WITH_DISABLED} value="diff" onChange={noop} />
        </Row>
        <Row label="overflow">
          <div style={{ width: 240 }}>
            <Tabs label="More tabs than fit" tabs={MORE_THAN_FIT} value="overview" onChange={noop} />
          </div>
        </Row>
      </Section>

      <Section title="Banner" note="A line that explains a condition where it applies. role=alert for a failure that just happened, role=status for a state that may change.">
        <div className="kit-stack">
          <Banner tone="neutral"><Icon name="info" size={14} /><span>Neutral: a note about what you are looking at.</span></Banner>
          <Banner tone="info"><Icon name="info" size={14} /><span>Info: worth knowing before you go on.</span></Banner>
          <Banner tone="warn" role="status"><Icon name="alert" size={14} /><span>Warn: this needs your attention.</span><Button size="sm">Fix</Button></Banner>
          <Banner tone="danger" role="alert"><Icon name="alert" size={14} /><span>Danger: it failed, and here is why.</span><Button size="sm">Retry</Button></Banner>
        </div>
      </Section>

      <Section title="Badge" note="A word beside the thing it describes. The tone carries the meaning; the word says it too.">
        <Row label="tones">
          {TONES.map((tone) => <Badge key={tone} tone={tone}>{tone}</Badge>)}
        </Row>
      </Section>

      <Section title="Small pieces">
        <Row label="Spinner">
          <Spinner size={12} /><Spinner /><Spinner size={20} />
        </Row>
        <Row label="Kbd">
          <Kbd>⌘K</Kbd><Kbd>↵</Kbd><Kbd>Esc</Kbd>
        </Row>
        <Row label="Icon">
          {(["chat", "board", "folder", "search", "check", "alert", "info", "terminal", "file", "branch", "mic", "speaker"] as const).map((name) => <Icon key={name} name={name} size={16} />)}
        </Row>
      </Section>

      <Section title="EmptyState" note="What a surface shows when it has nothing: what would be here, and the one thing to do about it.">
        <div className="kit-frame">
          <EmptyState icon="folder" title="No projects yet" actions={<Button variant="primary">Open a folder</Button>}>Open a folder to start a session in it.</EmptyState>
        </div>
      </Section>

      <Section title="Dialog" note="A modal question or form, drawn by the real component inside a frame so its overlay fills the frame, not the page. default is a question or a short form: 460px across, or the width it is given; only default takes a width. A tone, danger or warn, tints the icon at any size, and danger also draws the title and text in the danger colour. wide is a working surface: up to 1120px across and as tall as its content, up to the window less a margin; its body scrolls past that, and a body that must fill the window wants full. full fills the window less a margin and its body takes all the room between header and footer.">
        <div className="kit-stack" style={{ gap: "var(--sp-4)" }}>
          <Stage label="default">
            <Dialog
              title="Rename session"
              icon="pencil"
              onClose={null}
              footer={<><Button variant="ghost">Cancel</Button><Button variant="primary">Rename</Button></>}
            >
              <p>A question or a short form. It is as tall as its content, whatever the window.</p>
            </Dialog>
          </Stage>
          <Stage label="danger">
            <Dialog
              tone="danger"
              title="Delete this branch?"
              icon="trash"
              onClose={null}
              footer={<><Button variant="ghost">Cancel</Button><Button variant="danger">Delete branch</Button></>}
            >
              <p>The branch and the commits that are not merged are removed. It cannot be undone.</p>
            </Dialog>
          </Stage>
          <Stage label="warn">
            <Dialog
              tone="warn"
              title="Go on without a review?"
              icon="alert"
              onClose={null}
              footer={<><Button variant="ghost">Cancel</Button><Button variant="primary">Go on anyway</Button></>}
            >
              <p>This change has not been reviewed yet. Decide whether to go on without one.</p>
            </Dialog>
          </Stage>
          <Stage label="wide, long">
            <Dialog
              size="wide"
              title="Review #18"
              icon="file"
              bodyLabel="Review details"
              onClose={null}
              footer={<Button variant="primary">Done</Button>}
            >
              {Array.from({ length: 14 }, (_, i) => <p key={i}>{`Line ${i + 1} of a body taller than the frame: the dialog stops at the window and the body scrolls.`}</p>)}
            </Dialog>
          </Stage>
          <Stage label="wide, short">
            <Dialog
              size="wide"
              title="Review #19"
              icon="file"
              onClose={null}
              footer={<Button variant="primary">Done</Button>}
            >
              <p>A body shorter than the frame: the dialog is as tall as its content and sits in the middle, not stretched to the window.</p>
            </Dialog>
          </Stage>
          <Stage label="full">
            <Dialog
              size="full"
              title="Board"
              icon="board"
              onClose={null}
              footer={<Button>Close</Button>}
            >
              <div style={FILL}>The body fills what the header and footer leave.</div>
            </Dialog>
          </Stage>
        </div>
      </Section>
    </main>
  );
}
