# Reviewing canonical digest changes

The canonical law pins state, packet and combined SHA-256 digests and runs a
two-player snapshot fixture with hand-authored positions, velocities and health.
The fixture checks the stock client's decoded own state and enemy entity.

Before changing the digests, build this program from the previous pin and the
candidate with their selected Hirsel toolchains and locked dependencies.

```sh
"$HIRSEL" build determinism --locked --release -o target/determinism
target/determinism --decoded > target/canonical.txt
```

Compare the two captures with `diff -u`. The rows identify each authoritative
tick and player, packet and viewer, and decoded entity. Use the first changed
row to identify the behavior or format change that explains the new digests.
Record the expected deltas with the re-pin. If the rows match but a digest
changes, inspect the wire bytes or unprinted state fields until the difference
is explained.

Re-run the canonical law with fresh Cranelift and LLVM verdicts after updating
the pins. Keep the allocation and datagram bounds.
