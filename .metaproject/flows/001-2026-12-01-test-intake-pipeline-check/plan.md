# Desktop Flow lifecycle QA

Issue #905 supplies the existing test issue for the source-link check. This fixture run exercises the local Desktop Flow lifecycle. Telegram delivery is outside its scope.

1. Confirm the Flow can open the source issue and show its criteria on Desktop.
2. Replace the label in message.txt, verify the label, and run the existing health fixture predicate.
3. Commit the tested fixture change and its Flow package. Open a temporary PR targeting the dedicated fixture branch and verify the GitHub check, local review verdict, and recorded PR link.
4. Exercise the normal implementation and completion transitions, then reopen the Flow in Desktop.

## Desktop sign-off

After completion, reopen Desktop and record the Flow's Done status, PR link,
and task and criteria counts in the QA report.
