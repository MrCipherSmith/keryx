import { Badge } from "../components/Status";
import { Icon } from "../components/Icon";

/**
 * Marks a nested interactive `keryx shell` (or analogous) that lives in the built-in terminal —
 * a child under +agents, not an ordinary sidebar chat session.
 */
export function TerminalChildBadge() {
  return (
    <Badge className="badge-terminal" title="A nested keryx shell in the built-in terminal; selecting it focuses the terminal tab">
      <Icon name="terminal" size={10} />
      terminal
    </Badge>
  );
}
