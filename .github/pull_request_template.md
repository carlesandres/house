<!--
Thanks for the contribution. A few quick checks before you submit:

- DESIGN.md §3 (non-goals) and §7.3 (reserved keys) are firm.
- For new features, the proposal already exists as an issue.
- Tests + typecheck + lint + format:check pass locally (`bun test`,
  `bun run typecheck`, `bun run lint`, `bun run format:check`).
-->

## Summary

<!-- What does this PR change, and why? Keep it short. The diff says what; you say why. -->

## Pictures

<!--
Required when the PR changes app code (`src/` of apps/house or packages/*, not tests): the pr-pictures check
needs a picture or video uploaded to GitHub in this description, or a No visual change line.

Take the same picture on a commit of the base branch and on this PR, and name both commits, each on
its own line and outside this comment. The check does not read them; the reviewer does:

- **Before:** `<commit on the base branch, or none for a new screen>`
- **After:** `<commit of this PR>`

![<what the picture shows>](./after.png)

Save the description in body.md and upload the pictures with
`gh pr edit <number> --body-file body.md --attach ./before.png --attach ./after.png`,
or drag them into the description on github.com. A path to a file on your machine is not a picture.

If nothing a user sees changed, write a line like this instead, with the real reason:
No visual change: only renames an internal function

Delete this section when the PR changes no app code. CONTRIBUTING.md, "Pictures of what changed", says more.
-->

## Test plan

<!-- Bulleted list of what you ran / what you eyeballed. -->

- [ ] `bun test` passes
- [ ] `bun run typecheck` passes
- [ ] `bun run lint` passes
- [ ] `bun run format:check` passes
- [ ] If TUI behavior changed: ran the binary against a real directory and looked at it
- [ ] If keymap changed: every new binding has at least one test
- [ ] If users or maintainers will notice: added a `.changeset/*.md` note (`bun run changeset`)
- [ ] The PR description makes sense to someone without context: plain words, the why before the how, and technical terms or code names explained the first time they appear

## Notes for the reviewer

<!-- Anything non-obvious? Trade-offs you made? Things you'd push back on if reviewed? -->
