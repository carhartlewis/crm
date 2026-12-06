# Test pruning review

This is a targeted pass, not a completed audit of every test in the repository.

Deleted both workflow source colour-token scans (implementation/class checks), the three centre-square arithmetic tests, and nine workflow render tests covering static copy, classes, frame presence, and stylesheet markup. No replacement tests were added.

Remaining cases in the edited render suite:

- Waiting step: catches showing a resume countdown when sign-in intervention is required.
- Built-in step: catches exposing the Code tab for a locked built-in step even when the caller requests that tab.
- Unknown outcome: catches leaking the internal error marker instead of warning that a side effect may already have happened.

Existing edits were preserved. The baseline was the existing working tree, not HEAD.
