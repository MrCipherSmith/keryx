// Every piece of the UI kit on one page, in every state it has. Not part of the app: `bun run dev:kit`
// renders it with the real stylesheets (dev/kit.ts), so a change to a kit component or to a token is
// looked at here, in both themes, before it is looked for across forty screens.
//
// A component belongs here when it is in DESIGN.md. Overlays that need a live document (Dialog, Sheet,
// Menu, Toasts) are listed there and not drawn here.

import type { ReactNode } from "react";
import { Button, IconButton } from "./Button";
import { Icon } from "./Icon";
import { RoundButton } from "./RoundButton";
import { Badge, Banner, type Tone } from "./Status";
import { EmptyState, Kbd, Spinner } from "./ui";

const TONES: Tone[] = ["neutral", "info", "ok", "warn", "danger"];
const SURFACES = ["bg-canvas", "bg-surface", "bg-sunken", "bg-selected", "accent", "accent-soft", "danger", "danger-soft", "warn", "warn-soft", "ok", "ok-soft", "info", "info-soft"];
const TEXTS = ["fg", "fg-muted", "fg-subtle", "accent-text", "danger", "warn", "ok", "info"];
const SPACES = ["sp-1", "sp-2", "sp-3", "sp-4", "sp-5", "sp-6", "sp-7"];
const RADII = ["r-sm", "r-md", "r-lg", "r-xl", "r-pill"];
const SIZES = ["fs-xs", "fs-sm", "fs-md", "fs-lg", "fs-xl"];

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
    </main>
  );
}
