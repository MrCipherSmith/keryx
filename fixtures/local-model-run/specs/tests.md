# Tests for keryx

`unit/ir.ts`, `unit/lines.ts` and `unit/block.ts` are modules of keryx whose tests were taken away. Write them again next to the module: `unit/ir.test.ts` and so on, with `bun:test`. Do not change the modules: they are right.

The check changes the module in many small ways, one at a time, and runs your tests. A test that still passes has missed the change. It prints the changes that nobody noticed.

Good tests say in their names what the module promises, and check behaviour that its comments describe, not the text of the source.
