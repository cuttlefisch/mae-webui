// SPDX-License-Identifier: GPL-3.0-or-later
// Optional KB-view nav links (Floors, Review): shown only once the KB is confirmed to offer the view,
// hidden until then and whenever the check fails. The point is that the shell never offers an action
// the daemon can't serve, so a reader's click never dead-ends on an http_404 (the same principle as
// `papel-kb.ts`: don't show what can't be used). On the dev-token demo there is no person-session
// query surface to reach these features, so the check never confirms and the links stay hidden.

/**
 * Whether an optional-view nav link is shown: only when the view is confirmed available. While it is
 * unknown (undefined), or known to be absent (false), the link stays hidden, so it never leads to a
 * 404.
 */
export function optionalNavShown(available: boolean | undefined): boolean {
  return available === true;
}

/**
 * Whether the KB offers a view, from a probe of its backing query (e.g. vista-plantas.ts
 * `requestDerivedModel` for Floors): the probe resolving means the KB offers it; any refusal (no map
 * type, no person session, a connection failure) means it does not, for the purpose of the nav. Never
 * throws.
 */
export async function kbOffersView(probe: () => Promise<unknown>): Promise<boolean> {
  try {
    await probe();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the Review view is available to offer: the `kb/review.policy` read resolves AND the KB has
 * review turned on (`policy.review_enabled`). Any refusal (no person-session surface on the dev demo,
 * http_404, not a member) or review off means not available, so the nav never leads to a 404. Never
 * throws. Takes the call so it is testable without the daemon.
 */
export async function reviewEnabled(
  call: () => Promise<{ policy: { review_enabled: boolean } }>,
): Promise<boolean> {
  try {
    const r = await call();
    return r.policy.review_enabled;
  } catch {
    return false;
  }
}

/**
 * Shows or hides each nav element in `ids` according to `available` (optionalNavShown). An id with no
 * element is skipped, so it is safe to name a link that only exists in some modes (e.g. `menu-plantas`,
 * only with the server session). Takes just the `getElementById` it needs, so it is testable without a
 * full DOM.
 */
export function applyOptionalNav(
  doc: Pick<Document, "getElementById">,
  ids: readonly string[],
  available: boolean | undefined,
): void {
  const hidden = !optionalNavShown(available);
  for (const id of ids) {
    const el = doc.getElementById(id);
    if (el !== null) el.hidden = hidden;
  }
}
