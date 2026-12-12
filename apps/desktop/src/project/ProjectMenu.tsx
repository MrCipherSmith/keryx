// The title bar's Run menu: the setup scenarios (each one tab running its required steps), keryx init / update /
// graph build / sync, the read-only checks, the wiki commands, and wiki enrich (its own dialog).

import { useRef, useState } from "react";
import { SETUP_SCENARIOS, type SetupScenario } from "../../../../src/commands/setup-scenarios";
import { Icon, type IconName } from "../components/Icon";
import { Menu, type MenuItem } from "../components/Menu";
import { commandLine, PROJECT_COMMANDS, type ProjectCommand } from "./projectCommands";
import type { RunProjectCommand } from "./useProjectRunner";

const GROUP_ICON: Record<ProjectCommand["group"], IconName> = { Project: "play", Check: "checklist", Wiki: "file" };

interface Props {
  run: RunProjectCommand;
  runSetup: (scenario: SetupScenario) => void;
  onEnrich: () => void;
}

export function ProjectMenu({ run, runSetup, onEnrich }: Props) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const entry = (c: ProjectCommand): MenuItem => ({
    id: c.id,
    label: c.label,
    description: <span className="mono truncate">{commandLine(c.args)}</span>,
    icon: GROUP_ICON[c.group],
    onSelect: () => void run(c.args, `keryx ${c.args.join(" ")}`),
  });
  const group = (g: ProjectCommand["group"]) => PROJECT_COMMANDS.filter((c) => c.group === g).map(entry);
  const setup = (s: SetupScenario): MenuItem => ({
    id: `setup-${s.id}`,
    label: s.tab,
    description: `${s.title} · ${s.steps.filter((step) => step.required).length} steps`,
    icon: "play",
    onSelect: () => runSetup(s),
  });
  const items: MenuItem[] = [
    { kind: "header", id: "h-setup", label: "Setup" },
    ...SETUP_SCENARIOS.map(setup),
    { kind: "separator", id: "s-project" },
    { kind: "header", id: "h-project", label: "Project" },
    ...group("Project"),
    { kind: "separator", id: "s-check" },
    { kind: "header", id: "h-check", label: "Check" },
    ...group("Check"),
    { kind: "separator", id: "s-wiki" },
    { kind: "header", id: "h-wiki", label: "Wiki" },
    ...group("Wiki"),
    { kind: "separator", id: "s-enrich" },
    { id: "wiki-enrich", label: "Wiki enrich…", description: "Fill draft pages with a model: one job or waves", icon: "wand", onSelect: onEnrich },
  ];
  return (
    <>
      <button
        ref={btn}
        className="palette-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Run a setup scenario, a project command, a check or a wiki command in a terminal tab"
      >
        <Icon name="play" size={13} />
        <span>Run</span>
        <Icon name="chevronDown" size={12} />
      </button>
      {open ? <Menu anchor={btn.current} items={items} onClose={() => setOpen(false)} label="Project commands" width={340} /> : null}
    </>
  );
}
