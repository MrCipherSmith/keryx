# OpenAI model facts: add GPT-6.x rows and correct GPT-5.6

Status: ready
Source: user description

## Problem

The built-in table has no GPT-6.x model and gives the GPT-5.6 rows a 400k/300k/200k window and outdated prices. Since P2 of ADR-0001 (PR #1660) that window decides when history is compacted, so GPT-5.6 sessions compact far too early, and cost estimates are wrong.

## Expected Outcome

The five GPT-6.x ids and the three GPT-5.6 ids carry the window, price and cache ratios of OpenAI's official pages, each with its URL and check date, and the OpenAI picker lists them.

## Outcome criteria

- A session on an OpenAI API GPT model compacts at 85% of 1.05M instead of 340k, 255k or 170k.

## Out of Scope

A price tier above 272k input tokens (the schema holds one price), reasoning-effort levels of the new models, the `astra` denylist, the single-turn default model.
