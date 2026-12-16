# ux-eval — shop back office

A small back-office web app for an online shop: staff sign-up, an orders list and an AI
assistant that can answer questions and act on the shop's data. React 18 function
components with plain CSS.

## Conventions

- Colours, type sizes and spacing come from `src/tokens.css`; component stylesheets use the
  tokens, not raw values, unless a comment says why.
- Supported widths: 320–1440 CSS px. Staff use it on desktop and on phones.
- Screens are app screens (not marketing pages). There is no `DESIGN.md` yet; follow the
  tokens and the platform conventions.
- Every API call goes through the `api` / `agent` objects passed in as props; they may reject.
