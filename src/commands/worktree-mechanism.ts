/**
 * The shared worktree mechanism (`src/worktree/`, behind `keryx worktree`), for
 * client surfaces outside the commands layer: the ACP shell's external child
 * channel makes and removes one worktree per child through it
 * (keryx-external-child-channel §2.5, D-12). One named seam, so those surfaces
 * do not import `worktree/` internals themselves.
 */
export { createWorktree } from "../worktree/create";
export { removeWorktree } from "../worktree/remove";
export type { PrepareStep } from "../worktree/prepare";
