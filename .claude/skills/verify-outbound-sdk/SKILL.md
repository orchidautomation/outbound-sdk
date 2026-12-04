---
name: verify-outbound-sdk
description: Prove a change to orchidautomation/outbound-sdk works on the real surfaces a user touches — the built `outbound` CLI, its stdio MCP server, the insights, and the package on Node 22, Bun and Workers — from the unmerged branch, with the in-memory demo adapter and no vendor keys. Use for acceptance of SDK, CLI, MCP or packaging changes, and to reproduce a reported bug. Maintainer tooling, not one of the shipped outbound-sdk-* product skills. Use alongside orchid-work.
---

# Verify outbound-sdk

This skill lives in `.agents/skills/verify-outbound-sdk/`, where Codex finds it. This file only makes it discoverable in Claude Code. Read `.agents/skills/verify-outbound-sdk/SKILL.md` from the repository root and follow it; resolve its relative links from that directory. Keep the `description` above identical to that file's; that file wins if they differ.
