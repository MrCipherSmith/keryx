# Assistant v2: checks left before the release

Status: open. Written 2026-12-24. The owner released 1.0.0 on 2026-12-24, before these checks were finished; its release
notes say so. The 24-hour run was going on at that time. Both checks are still to be done.

The program is on `main` and its features are on by default. Two checks were put off by the owner on 2026-12-24. Run
them before the release, and write the result into the `### Live check` section of that release in `CHANGELOG.md`.

## 1. A day of continuous work

Let the assistant run for 24 hours in the build that is to be released, with Telegram connected.

- The process stays up. Its memory and the number of open files do not keep growing.
- Telegram polling recovers after sleep and after a network change.
- The digest comes once, at the set time.
- No card is left open after its request was answered or expired.

## 2. Spend limits with a provider that has prices

On 2026-12-23 a limit of $0.01 was set with a subscription provider. Its calls have no price, so the limit was never
reached. Limits have only been checked by automated tests. With a provider that reports a price, check:

- `keryx assistant limits set --daily <small amount>`: the turn stops at the limit, and one card asks what to do.
- Each answer on that card does what it says, and the chat goes on after the limit is raised.
- An errand with its own limit is paused at it, and goes on after its limit is raised.
- `keryx assistant spend` and the digest show the same total as the provider, apart from calls named as unpriced.

Set a small limit on the provider's side too, so that a failure of this check costs little.

## Not run in the live check of 2026-12-23

The "still working" card. See
[the record](../telegram-roles-split/live-verification-2026-12-23.md).

## After the release: an answer in a session's topic

Once the hub runs the released version, answer a Desktop session's request inside its hub topic. In the live check of
session topics (2026-12-24) the hub was still 0.7.1, which cannot do it.
