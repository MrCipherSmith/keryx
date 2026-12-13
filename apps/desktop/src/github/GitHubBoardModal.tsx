import type { ReactNode } from "react";
import { IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Dialog } from "../components/ui";
import "./GitHubPanel.css";

export interface GitHubBoardModalProps {
  /** Which full board the modal holds: the Pull requests board or the Issues board. */
  kind: "pulls" | "issues";
  onClose(): void;
  /** The board itself, rendered as the screen rendered it before Stage 4. */
  children: ReactNode;
}

const TITLE: Record<GitHubBoardModalProps["kind"], string> = { pulls: "Pull requests", issues: "Issues" };

/**
 * The full Pull requests or Issues board over the whole window (spec §7.8). The board's details open inside it, as on the
 * screen; its overlay checks count only dialogs opened over it (`useOverlayOpen`). Closing returns focus to the control
 * that had it when the modal opened (the panel's Expand), through `Dialog`'s focus trap.
 */
export function GitHubBoardModal({ kind, onClose, children }: GitHubBoardModalProps) {
  return (
    <Dialog
      size="full"
      title={TITLE[kind]}
      onClose={onClose}
      overlayClassName="github-board-modal"
      headerActions={(
        <IconButton label="Close" className="github-board-modal-close" onClick={onClose}>
          <Icon name="x" />
        </IconButton>
      )}
    >
      {children}
    </Dialog>
  );
}
