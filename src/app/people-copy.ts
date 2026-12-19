/* Words on the People page. No imports, so specs can load it in node.
   The copywriter owns the wording (work item #150). */

/** Shown to every non-owner where the owner's Invite button sits: only the
    workspace's owner (the student) can invite people. `name` is the owner's
    first name; `nameless` is for an owner with no name on their profile. */
export const INVITE_OWNER_ONLY = {
  named: (name: string) => `Only ${name} can invite people to this workspace.`,
  nameless: 'Only the student can invite people to this workspace.',
}
