# Acme Payments Agent Guidelines

- Always run `vitest` and `tsc` before marking a task complete.
- Never commit `.env` files, `STRIPE_SECRET_KEY`, or payment webhook secrets.
- Use `git diff` to verify only scoped modules changed.
- Keep all HTTP client calls strictly behind documented service adapters.
